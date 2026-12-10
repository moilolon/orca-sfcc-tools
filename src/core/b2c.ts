// The only module that starts a process: the official b2c CLI. It applies the role guard and the
// flag allow list, puts the role's host and credentials (from src/core/dw-config.ts), and the way
// of sending the client's secret when the file names one, in the environment of the child and
// never in its arguments, and tells b2c to load no configuration file of its own.
//
// On Windows `b2c` is usually a `.cmd` shim, which Node only starts through cmd.exe. The command
// line is then built here: each argument quoted for the program's own parser and its cmd.exe
// characters escaped twice (once for `cmd /c`, once for the shim's `%*`). That is enough for a
// plain shim, but a version manager's shim starts a second one and parses the line a third time,
// so an argument that holds a character cmd.exe reads itself (`" % ^ & | < > !`, a line break or
// any other control character) is refused before anything starts. Spaces and the rest arrive
// whole.
//
// What b2c prints: with `--json` a one-shot command writes one JSON document on stdout and exits
// 0; log lines and update notices go to stderr. Any other exit code is a failure (a version
// manager's shim turns every failure into 126), stdout is then empty and the error, when there
// is one, is the last JSON line of stderr or else its last `ERROR:` line. A long-lived command
// with `--jsonl` writes one JSON event per line on stderr; `debug` speaks the debug adapter
// protocol, framed in bytes, on stdin and stdout.
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, posix, resolve as resolvePath, win32 } from 'node:path'
import { AUTH_METHOD_VARIABLE, configFolderOf, DW_KEYS, hasConfigFile, loadConfig, mainCheckoutOf, type B2cEnvironment, type ClientAuthMethod, type FileSystem, type LoadedConfig } from './dw-config.ts'
import { commandOf, guard, isRole, refusedFlag, ROLES, topicOf, type ConfigState, type Role, type RoleState, type Suffixes } from './instances.ts'
import type { Disposable, Logger } from './piece.ts'
import { memoryChoices, type SandboxChoices } from './sandbox-choice.ts'
import type { Settings } from './settings.ts'

export type B2cErrorCode =
  | 'b2c_not_found'
  | 'b2c_failed'
  | 'b2c_timeout'
  | 'aborted'
  | 'role_refused'
  | 'role_required'
  | 'role_not_configured'
  | 'credentials_missing'
  | 'value_invalid'
  | 'auth_method_invalid'
  | 'flag_not_allowed'
  | 'unsafe_argument'
  | 'cwd_not_found'
  | 'config_invalid'
  | 'config_root_refused'
  | 'sandbox_not_found'
  | 'sandbox_changed'
  | 'sandbox_file_changed'
  | 'settings_unavailable'

/**
 * Its message is its code and nothing else. `detail` is b2c's own error text when it gave one,
 * with every value read from a dw.json masked. `argument` is the position
 * (from 0) of the argument a `flag_not_allowed` or `unsafe_argument` refused, never its text.
 * `spawned` is what the runner knows of the process: false when it refused the call before starting
 * one (every check of `prepare`, an abort before the start) or the process could not start (spawn
 * threw, or reported an error with no pid, as Node does for a process that never ran); true once a
 * process ran (a timeout, an abort, an exit other than 0); null when nobody said.
 */
export class B2cError extends Error {
  readonly code: B2cErrorCode
  readonly exitCode: number | null
  readonly detail: string | null
  readonly argument: number | null
  readonly spawned: boolean | null
  constructor(code: B2cErrorCode, extra: { exitCode?: number | null; detail?: string | null; argument?: number | null; spawned?: boolean | null } = {}) {
    super(code)
    this.name = 'B2cError'
    this.code = code
    this.exitCode = extra.exitCode ?? null
    this.detail = extra.detail ?? null
    this.argument = extra.argument ?? null
    this.spawned = extra.spawned ?? null
  }
}

/**
 * Whether an error says no process was started for the call: `spawned` false, as the runner sets
 * it. Read from what the runner reports, never from a list of codes.
 */
export function neverStarted(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { spawned?: unknown }).spawned === false
}

/** What `prepare` threw, said to have started nothing: whatever it is, no process ran. */
function beforeStart(error: unknown): unknown {
  if (error instanceof B2cError) return new B2cError(error.code, { exitCode: error.exitCode, detail: error.detail, argument: error.argument, spawned: false })
  if (error && typeof error === 'object') return Object.assign(error, { spawned: false })
  return error
}

type Chunk = string | Uint8Array
type Readable = { on(event: 'data', listener: (chunk: Chunk) => void): unknown } | null
type Writable = {
  write(data: string | Uint8Array): unknown
  end(): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
} | null

/** The part of a Node ChildProcess the runner uses; tests pass a fake. */
export type ChildLike = {
  readonly pid?: number
  readonly stdin?: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  on(event: 'error', listener: (error: Error & { code?: string }) => void): unknown
  on(event: 'exit' | 'close', listener: (code: number | null) => void): unknown
  kill(): boolean
}

export type SpawnOptions = {
  cwd?: string
  env: Record<string, string>
  windowsVerbatimArguments: boolean
  windowsHide: true
  /** A one-shot command has no stdin; a long-lived one gets a pipe its caller can write to. */
  stdio: ['ignore' | 'pipe', 'pipe', 'pipe']
}

export type Spawner = (file: string, args: readonly string[], options: SpawnOptions) => ChildLike

export type RunOptions = {
  /** The environment whose credentials b2c gets. `docs` and `--version` need none. */
  role?: Role
  /**
   * Where b2c runs. Default: the user's home folder, never the worker's own (Orca starts the
   * worker in its install folder).
   */
  cwd?: string
  signal?: AbortSignal
  /** Default two minutes. */
  timeoutMs?: number
  /**
   * The id of the sandbox this call must reach (`sandboxId()`), for an operation that began on
   * one sandbox. The call is refused before anything starts (`sandbox_changed`) when the dw.json
   * read for this very call names another sandbox (another entry chosen, or the file edited), or
   * none. The check and the environment handed to b2c come from one read of the file.
   */
  sandboxId?: string
} & ConfigChoice

/**
 * The folder whose dw.json one call reads, named by the caller (null: none, so no role is
 * configured). Left out, it is the one `configRoot()` names at that moment. A piece that follows
 * one operation over several calls names the folder it began with, so a focus change in between
 * does not give it another file; nothing else changes for the other calls. Only the folder of a
 * local workspace Orca lists, or the main checkout of one, may be named: any other is refused
 * with `config_root_refused` before anything is read.
 */
export type ConfigChoice = { configRoot?: string | null }

/**
 * `json` is the parsed stdout; undefined when b2c printed nothing (`code activate`, `delete`).
 * All three are as b2c printed them, hosts included: a piece needs the data. Whatever of it a
 * piece shows, logs or sends to a panel goes through `mask` first.
 */
export type RunResult = { stdout: string; stderr: string; json: unknown }

/**
 * One line of a long-lived command's stderr: its JSON event, or the raw text. Both arrive
 * masked, once the line is whole: the text, without its ANSI escape sequences, and every string
 * of the JSON, keys included (b2c names the host in its messages). A JSON line nested deeper
 * than `MAX_JSON_DEPTH` arrives as its text, each of its strings masked as the JSON's would be.
 * Only the values of dw.json are masked: a file name, a code version or a cartridge name in an
 * event is as b2c wrote it.
 */
export type B2cEvent = { json: unknown } | { text: string }

export type StartOptions = Omit<RunOptions, 'timeoutMs'> & {
  /** Adds `--jsonl`, so b2c writes its log as one JSON event per line of stderr. */
  jsonl?: boolean
  /** Each line of stderr, already masked: its JSON when the line parses, its text otherwise. */
  onEvent?: (event: B2cEvent) => void
  /**
   * Stdout as it arrives, in raw chunks: a debug adapter frames its messages in bytes. Never
   * masked: what a piece shows of it goes through `mask` first.
   */
  onStdout?: (chunk: Uint8Array) => void
}

/** Why a process could not be started, in the codes `run()` throws for the same failures. */
export type StartFailure = Extract<B2cErrorCode, 'b2c_not_found' | 'cwd_not_found' | 'b2c_failed'>

/**
 * How a long-lived command ended: by itself with `exitCode`, by `stop()`, or, with `reason`,
 * because the process could not be started at all (there is then no exit code and no output).
 */
export type Exit = { exitCode: number | null; stopped: boolean; reason?: StartFailure }

export type Running = {
  /**
   * Resolves when the process ended and its output was handed over, or at once when `stop()` is
   * called or the process fails to start. A process whose pipes stay open after it ended (a
   * grandchild holds them) is not waited for longer than a moment. Nothing reaches `onEvent` or
   * `onStdout` once it has resolved.
   */
  readonly exited: Promise<Exit>
  /** Writes to the child's stdin. False once the process ended or its stdin was closed. */
  write(data: string | Uint8Array): boolean
  /** Closes the child's stdin. */
  end(): void
  stop(): void
}

/**
 * The sandboxes a file lists under `configs`, by name (the one value of dw.json a view may show),
 * and the one chosen for the sandbox role (null: the plain keys). `chosen` may be a name the file
 * no longer lists: the role is then `incomplete`.
 */
export type SandboxChoiceState = {
  names: string[]
  chosen: string | null
  /**
   * The token of the file these names come from (a salted hash of its folder, never the path);
   * `chooseSandbox` refuses a choice whose token is not that of the file it would apply to. Null
   * with no file; absent from a stand-in.
   */
  file?: string | null
  /**
   * The name the file gives its plain keys' sandbox (a top-level `name`), shown in place of "the
   * plain keys"; null without one. Display only: the plain keys are still the choice null.
   */
  plain?: string | null
}

/**
 * What dw.json configures: the file's own state and each role's, and the sandboxes it lists. A
 * stand-in may leave `sandbox` out: then the plain keys, and no other.
 */
export type InstancesState = { config: ConfigState; instances: Record<Role, RoleState>; sandbox?: SandboxChoiceState }

/** Whether the sandbox chosen is one the file no longer lists. */
export function sandboxMissing(state: Pick<InstancesState, 'sandbox'>): boolean {
  const chosen = state.sandbox?.chosen ?? null
  return chosen !== null && !(state.sandbox?.names ?? []).includes(chosen)
}

/**
 * The key a list kept per sandbox is kept under: the role's own name, and for the sandbox role
 * with an entry of `configs` chosen, `sandbox:<name>`. The plain keys' sandbox stays `sandbox`, as
 * before the choice existed.
 */
export function sandboxListKey(role: Role, state: Pick<InstancesState, 'sandbox'>): string {
  const chosen = state.sandbox?.chosen ?? null
  return role === 'sandbox' && chosen !== null ? `sandbox:${chosen}` : role
}

export type B2c = {
  /** A one-shot command; `--json` is added. Throws a B2cError unless b2c exits 0. */
  run(args: readonly string[], options?: RunOptions): Promise<RunResult>
  /**
   * A long-lived command (`code watch`, `logs tail`, `debug`). Both of its output streams are
   * always read, whether or not the caller listens, so the process never blocks on a full pipe.
   */
  start(args: readonly string[], options?: StartOptions): Promise<Running>
  /**
   * b2c's version, `null` when it answers something unexpected. One process each call, stopped
   * after `VERSION_TIMEOUT_MS` or when `signal` aborts: src/core/b2c-version.ts keeps what it read.
   */
  version(options?: { signal?: AbortSignal }): Promise<string | null>
  /** The state of dw.json and of each role. The only thing the rest of the plugin learns of it. */
  instances(options?: ConfigChoice): Promise<InstancesState>
  /**
   * Whether the workspace at `root` (a folder of this machine) has a configuration file to read,
   * by the same rule as the one read for it (its `dw.json`, else its main
   * checkout's). Only whether it exists: the file is not read, and it never throws.
   */
  hasConfig(root: string): Promise<boolean>
  /**
   * `text` as it may be shown: every value the runner has read from a dw.json since the worker
   * started is masked, for every role and whichever workspace is focused now, and the home
   * folder, after its ANSI escape sequences are stripped. By exact value, never by shape: other
   * names stay whole. For what a piece takes from a `run()` result or from stdout (b2c is started
   * with `NO_COLOR=1`, so it should print no colour); error details and stderr events are masked
   * already.
   */
  mask(text: string): Promise<string>
  /**
   * Whether `value` is the host of `role`: the whole of it, in any letter case. False for
   * anything that is not a text, and it never throws. It lets a piece find its own instance in
   * a list b2c returns without ever holding the host.
   */
  isHost(role: Role, value: unknown, options?: ConfigChoice): Promise<boolean>
  /**
   * The folder whose dw.json a call naming `root` reads: `root` itself, or its main checkout when
   * only that one holds the file; null when neither does. A piece keeps it to name that file
   * later, even once `root` is gone. Refused (`config_root_refused`) like a named root.
   */
  configFolder(root: string): Promise<string | null>
  /**
   * A stable id of the sandbox role's host, for a piece to tell one sandbox from another without
   * holding the host: a SHA-256 of the host in lower case, salted with a random value created once
   * per machine and kept in core's storage. Null when the role has no host (none configured, or a
   * name chosen that the file no longer lists) or the file cannot be read. Never throws.
   */
  sandboxId(options?: ConfigChoice): Promise<string | null>
  /**
   * Chooses the sandbox the sandbox role reads in the file the call reads (`configRoot`, else the
   * folder `configRoot()` names): an entry of `configs` by its name, or null for the plain keys.
   * Kept per file, by the folder `configFolder()` names. Refused (`sandbox_not_found`) for a name
   * the file does not list, or when there is no file; with `file`, refused (`sandbox_file_changed`)
   * unless it is the token (`SandboxChoiceState.file`) of the file this call reads. A change is
   * told to every `onSandboxChanged`.
   */
  chooseSandbox(name: string | null, options?: ConfigChoice & { file?: string }): Promise<void>
  /** Called after each change of a choice, whichever file it was made for. */
  onSandboxChanged(listener: () => void): Disposable
}

export type B2cDeps = {
  /** The key suffixes of the project worked on, and the b2c to run. */
  settings: Pick<Settings, 'suffixes' | 'b2cPath'>
  /** The workspace whose dw.json is read. */
  configRoot: () => Promise<string | null>
  /**
   * The folders of the local workspaces Orca lists: a call may name one of them, or the main
   * checkout of one, as the folder whose dw.json it reads. None: no call may name a folder.
   */
  knownRoots?: () => Promise<string[]>
  log?: Logger
  spawn?: Spawner
  platform?: string
  /** The environment the child inherits (minus every `SFCC_*` variable). */
  env?: Record<string, string | undefined>
  isFile?: (path: string) => Promise<boolean>
  isDirectory?: (path: string) => Promise<boolean>
  killTree?: (child: ChildLike) => void
  fs?: FileSystem
  /** The sandbox chosen per file and the salt of the ids, in core's storage. Default: in memory. */
  choices?: SandboxChoices
  /** The user's home folder: the default `cwd`, and the base of the profile variables. */
  homedir?: string
  /** How long a process that ended is given to close its pipes. Default one second. */
  pipeGraceMs?: number
}

const DEFAULT_TIMEOUT_MS = 120_000
/**
 * How long `b2c --version` may run. Nobody waits for it past a few seconds (a status answers what
 * is known, src/core/b2c-version.ts), and one runs at a time, so it only bounds how long a process
 * that hangs is left: room for three times the slowest answer seen through a shim on a loaded
 * machine (about 35 s), where the 30 s it had cut such an answer short.
 */
export const VERSION_TIMEOUT_MS = 100_000
const DEFAULT_PIPE_GRACE_MS = 1_000
/** More output than this from one command is cut. */
const MAX_OUTPUT_CHARS = 32 * 1024 * 1024

/**
 * How each role may sign in, in order. Never a browser sign-in or a saved session: with no
 * usable credentials b2c fails instead of opening a browser.
 */
export function authMethodsFor(role: Role | undefined): string {
  return role === 'sandbox' ? 'client-credentials,basic' : 'client-credentials'
}

// ---------------------------------------------------------------------------------------------
// Finding the executable and building the command line

function valueOf(env: Record<string, string | undefined>, wanted: string): string | undefined {
  const key = Object.keys(env).find((name) => name.toUpperCase() === wanted)
  return key ? env[key] : undefined
}

async function defaultIsFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function defaultIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The file `name` starts: a path as given, or the first match on PATH. On Windows only names
 * with an extension of PATHEXT can run, so `b2c` finds `b2c.cmd` (never the extensionless shell
 * script some installers put beside it).
 */
export async function resolveExecutable(
  name: string,
  { platform, env, isFile }: { platform: string; env: Record<string, string | undefined>; isFile: (path: string) => Promise<boolean> }
): Promise<string | null> {
  const windows = platform === 'win32'
  const joinPath = windows ? (dir: string, file: string) => `${dir.replace(/[\\/]+$/, '')}\\${file}` : posix.join
  const hasDir = /[\\/]/.test(name)
  let extensions = ['']
  if (windows) {
    const pathext = (valueOf(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase())
    if (!pathext.includes(extname(name).toLowerCase())) extensions = pathext
  }
  const dirs = hasDir ? [''] : (valueOf(env, 'PATH') || '').split(windows ? ';' : ':').filter(Boolean)
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = hasDir ? name + ext : joinPath(dir, name + ext)
      if (await isFile(candidate)) return candidate
    }
  }
  return null
}

/** Quotes one argument for the parser every Windows program uses (CommandLineToArgvW). */
export function quoteWindowsArgument(arg: string): string {
  let out = '"'
  let backslashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"'
      backslashes = 0
    } else {
      out += '\\'.repeat(backslashes) + ch
      backslashes = 0
    }
  }
  return out + '\\'.repeat(backslashes * 2) + '"'
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g

/** An argument for a `.cmd` shim: quoted, then its cmd.exe characters escaped twice. */
export function escapeShimArgument(arg: string): string {
  return quoteWindowsArgument(arg).replace(CMD_META, '^$1').replace(CMD_META, '^$1')
}

/**
 * What no argument of a `.cmd` or `.bat` may hold: the characters cmd.exe reads itself, and
 * every control character (a line break ends the command; a tab is one too). The escaping above
 * covers two parses of the line; a shim that starts another shim parses it once more, where a
 * quote closes the quoting, `%NAME%` expands (to a credential, if it names one of the child's
 * variables) and `&` starts another command.
 */
const SHIM_UNSAFE = /["%^&|<>!\u0000-\u001f\u007f]/

/** The position of the first argument a `.cmd` or `.bat` cannot be given safely, or -1. */
export function unsafeShimArgument(args: readonly string[]): number {
  return args.findIndex((arg) => SHIM_UNSAFE.test(arg))
}

/**
 * What to spawn for `file` with `args`: the file itself, or cmd.exe around a shim. Throws
 * `unsafe_argument`, with the position of the argument, before anything is started.
 */
export function commandFor(
  file: string,
  args: readonly string[],
  { platform, env }: { platform: string; env: Record<string, string | undefined> }
): { file: string; args: string[]; verbatim: boolean } {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    // A quote or percent sign in the shim's own path would be read by cmd.exe itself.
    if (/["%]/.test(file)) throw new B2cError('unsafe_argument')
    const unsafe = unsafeShimArgument(args)
    if (unsafe !== -1) throw new B2cError('unsafe_argument', { argument: unsafe })
    const line = [`"${file}"`, ...args.map(escapeShimArgument)].join(' ')
    const shell = valueOf(env, 'COMSPEC') || 'cmd.exe'
    return { file: shell, args: ['/d', '/s', '/v:off', '/c', `"${line}"`], verbatim: true }
  }
  const nul = args.findIndex((arg) => arg.includes('\0'))
  if (nul !== -1) throw new B2cError('unsafe_argument', { argument: nul })
  return { file, args: [...args], verbatim: false }
}

// ---------------------------------------------------------------------------------------------
// Environment, arguments and output

/**
 * The variables the child does not inherit: the two that turn colour on whatever the output is,
 * and `NO_COLOR` itself in any letter case, which the child gets as `NO_COLOR=1`.
 */
const COLOUR_VARIABLES = /^(?:FORCE_COLOR|CLICOLOR_FORCE|NO_COLOR)$/i

/**
 * The child's environment: everything the worker has except any `SFCC_*` variable (so no
 * inherited `SFCC_INSTANCE` or credential) and `FORCE_COLOR` or `CLICOLOR_FORCE`, with
 * `NO_COLOR=1` so b2c prints no colour, then no configuration or `.env` file of b2c's own,
 * the role's sign-in methods and its variables, and `SFCC_CLIENT_AUTH_METHOD` only when the file
 * names one (an inherited one is dropped with the rest of `SFCC_*`, so b2c then uses its default).
 *
 * Orca starts the worker with a trimmed environment. On Windows a missing `APPDATA`,
 * `LOCALAPPDATA` or `USERPROFILE` is filled from the home folder, since b2c keeps its cache and
 * configuration under them.
 */
export function childEnvironment(
  base: Record<string, string | undefined>,
  vars: B2cEnvironment,
  { platform, homedir: home, role, clientAuthMethod }: { platform: string; homedir: string; role?: Role; clientAuthMethod?: ClientAuthMethod }
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !/^SFCC_/i.test(key) && !COLOUR_VARIABLES.test(key)) env[key] = value
  }
  // b2c prints no colour: what it writes on stdout reaches a piece raw, and a colour code right
  // before a short value would keep it from being masked.
  env.NO_COLOR = '1'
  if (platform === 'win32' && home) {
    const root = home.replace(/[\\/]+$/, '')
    const defaults: Record<string, string> = {
      USERPROFILE: root,
      APPDATA: `${root}\\AppData\\Roaming`,
      LOCALAPPDATA: `${root}\\AppData\\Local`
    }
    for (const [name, value] of Object.entries(defaults)) {
      if (!valueOf(env, name)) env[name] = value
    }
  }
  env.SFCC_CONFIG = ''
  env.SFCC_DOTENV_FILE = ''
  env.SFCC_AUTH_METHODS = authMethodsFor(role)
  for (const variable of Object.values(DW_KEYS)) {
    const value = vars[variable]
    if (value !== undefined) env[variable] = value
  }
  if (clientAuthMethod) env[AUTH_METHOD_VARIABLE] = clientAuthMethod
  return env
}

/**
 * From this length a value of dw.json is looked for anywhere inside an argument or a text. A
 * shorter one is an ordinary word as often as not (a user called `admin`, a code version called
 * `admin-fix`), so it counts only where it stands alone.
 */
const LONG_VALUE = 8

/**
 * From this length the first label of a host can name the instance, and is masked on its own
 * when it also holds a digit or a hyphen (`abcd-005`, `shop-eu01-test`). A plain word
 * (`staging`, `production`) is an ordinary word: it is masked only as part of the whole host.
 */
const INSTANCE_LABEL = 6

/** Whether the first label of a host names an instance rather than being an ordinary word. */
function namesInstance(label: string): boolean {
  return label.length >= INSTANCE_LABEL && /[\d-]/.test(label)
}

/** What b2c's logger prints in place of the secret half of a Basic header it redacts. */
const REDACTED = 'REDACTED'

/** `text` as `application/x-www-form-urlencoded` writes it (a space is `+`). */
function formEncoded(text: string): string {
  return new URLSearchParams([['', text]]).toString().slice(1)
}

/**
 * The base64 of one `left:right` pair, as an `Authorization: Basic` header carries it: its
 * UTF-8 bytes, and its Latin-1 bytes too when every character fits in one and they differ (what
 * `btoa` encodes); each in the standard and the URL-safe alphabets, with and without padding.
 * At most eight forms.
 */
function base64Forms(pair: string): string[] {
  const encodings = [Buffer.from(pair, 'utf8')]
  if (/[\u0080-ÿ]/.test(pair) && !/[^\u0000-ÿ]/.test(pair)) encodings.push(Buffer.from(pair, 'latin1'))
  const urlSafe = (text: string) => text.replace(/\+/g, '-').replace(/\//g, '_')
  return encodings.flatMap((bytes) => {
    const padded = bytes.toString('base64')
    const bare = padded.replace(/=+$/, '')
    return [padded, bare, urlSafe(padded), urlSafe(bare)]
  })
}

/**
 * Every base64 form of the Basic pairs a role's values make, which b2c may print in a header:
 * - `user:password` (the sandbox's sign-in) and `user:REDACTED` (b2c's own redaction of it);
 * - `client-id:client-secret`, raw and with each half form-encoded (how the SDK signs in to
 *   Account Manager by default), and `client-id:REDACTED` in both.
 * Bounded: at most 48 forms per role.
 */
export function basicForms(vars: B2cEnvironment): string[] {
  const pairs: string[] = []
  const { SFCC_USERNAME: user, SFCC_PASSWORD: password, SFCC_CLIENT_ID: id, SFCC_CLIENT_SECRET: secret } = vars
  if (user) {
    if (password) pairs.push(`${user}:${password}`)
    pairs.push(`${user}:${REDACTED}`)
  }
  if (id) {
    if (secret) pairs.push(`${id}:${secret}`, `${formEncoded(id)}:${formEncoded(secret)}`)
    pairs.push(`${id}:${REDACTED}`, `${formEncoded(id)}:${REDACTED}`)
  }
  return [...new Set([...new Set(pairs)].flatMap(base64Forms))]
}

/**
 * ANSI escape sequences: colours and other CSI sequences, OSC sequences (a terminal title, a
 * link), the escapes with intermediate bytes (`ESC ( B`) and the two-character escapes, `ESC 7`
 * and `ESC 8` (save and restore the cursor) included. A colour code ends in a letter
 * (`ESC[1m`), which would leave a short value right after it no longer standing alone, and so
 * unmasked. An OSC sequence ends at its terminator on the same line: one without it loses only
 * its `ESC ]`, and the text after it is kept.
 */
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)|\u001b[ -/]+[0-~]|\u001b[0-~]|\u009b[0-?]*[ -/]*[@-~]/g

/** `text` without its ANSI escape sequences. */
export function stripAnsi(text: string): string {
  return text.includes('\u001b') || text.includes('\u009b') ? text.replace(ANSI, '') : text
}

/**
 * The position of the first argument that holds a value read from dw.json, or -1, in any letter
 * case. The runner passes the base64 forms of each role's Basic pairs (`basicForms`) among the
 * values: whatever is masked may not go in an argument. A value of eight characters or more is looked for anywhere in the argument; a shorter
 * one only as the whole argument or the whole value of a `--flag=value`, so it does not block
 * unrelated ones.
 */
export function argumentWithValue(args: readonly string[], values: readonly string[]): number {
  const known = values.filter(Boolean).map((value) => value.toLowerCase())
  return args.findIndex((arg) => {
    const lower = arg.toLowerCase()
    const equals = lower.startsWith('-') ? lower.indexOf('=') : -1
    const flagValue = equals === -1 ? null : lower.slice(equals + 1)
    return known.some((value) => (value.length >= LONG_VALUE ? lower.includes(value) : lower === value || flagValue === value))
  })
}

function withFlag(args: readonly string[], flag: '--json' | '--jsonl' | null): string[] {
  return flag === null || topicOf(args) === '--version' || args.includes(flag) ? [...args] : [...args, flag]
}

function parseJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The source of a pattern that finds `text` in any letter case, without the `i` flag: each letter
 * becomes the class of its cases (`[hH]`), so needles of either kind share one pattern.
 */
function anyCaseSource(text: string): string {
  let source = ''
  for (const char of text) {
    const cases = new Set([char, char.toLowerCase(), char.toUpperCase()].filter((each) => [...each].length === 1))
    source += cases.size > 1 ? `[${[...cases].join('')}]` : escapeRegExp(char)
  }
  return source
}

/** Where a short value stands alone: not inside a word, a hyphenated name or a dotted one. */
const ALONE_BEFORE = '(?<![\\p{L}\\p{N}_-])(?<![\\p{L}\\p{N}_-]\\.)'
const ALONE_AFTER = '(?![\\p{L}\\p{N}_-])(?!\\.[\\p{L}\\p{N}_-])'

function percentEncoded(value: string): string {
  try {
    return encodeURIComponent(value)
  } catch {
    return value
  }
}

/** A part of a text, from `start` up to `end` (not included). */
type Span = [start: number, end: number]

/**
 * Every needle `finder` finds in `text`, overlapping ones included, in order of where they start:
 * `finder` is the alternation of the needles, the longest first, so at each position where a
 * needle starts it gives the longest one that does, and the next try starts one character on,
 * inside it. Every needle found is inside the span of the longest one at its position.
 */
function findAll(finder: RegExp, text: string): Span[] {
  const spans: Span[] = []
  finder.lastIndex = 0
  for (let match = finder.exec(text); match !== null; match = finder.exec(text)) {
    const start = match.index
    spans.push([start, start + match[0].length])
    finder.lastIndex = start + ((text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1)
  }
  return spans
}

/**
 * The union of two lists of spans, each in order of where its spans start, as one list in order
 * whose spans neither overlap nor touch: those that do are joined into one. Linear.
 */
function union(a: Span[], b: Span[]): Span[] {
  const out: Span[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    const [start, end] = j >= b.length || (i < a.length && a[i][0] <= b[j][0]) ? a[i++] : b[j++]
    const last = out[out.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

/** How many characters `spans` cover, when no two of them overlap. */
function covered(spans: Span[]): number {
  return spans.reduce((sum, [start, end]) => sum + end - start, 0)
}

/** `text` with each of `spans` (in order, apart) replaced by `fill` of its length. */
function replaced(text: string, spans: Span[], fill: (length: number) => string): string {
  const parts: string[] = []
  let at = 0
  for (const [start, end] of spans) {
    parts.push(text.slice(at, start), fill(end - start))
    at = end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

/** What a masker builds once per change of the values it knows (`createMasker`). */
type Finders = { long: RegExp | null; short: RegExp | null; shortCount: number; opens: Set<string>; closes: Set<string> }

/** A character a word is made of, so one that keeps a short value beside it from standing alone. */
const WORD_CHARACTER = /^[\p{L}\p{N}_-]$/u

/** The character of `text` that begins at `index`; empty past its end. */
function charFrom(text: string, index: number): string {
  const code = text.codePointAt(index)
  return code === undefined ? '' : String.fromCodePoint(code)
}

/** The character of `text` that ends right before `index`; empty at its start. */
function charBefore(text: string, index: number): string {
  if (index <= 0) return ''
  const pair = index >= 2 ? text.slice(index - 2, index) : ''
  return [...pair].length === 1 ? pair : text.charAt(index - 1)
}

/**
 * What hides the values of dw.json in a text. It masks by exact value and never by shape:
 * guessing what looks like a host destroys ordinary names (`jquery.min.js`,
 * `dw.order.calculate`, a Java package in a stack trace) that a piece needs whole.
 *
 * It remembers every value it is given and never forgets one, so a text is masked the same
 * whichever workspace is focused when it is masked. What is masked:
 * - each value, as it is written in the file; a host in any letter case;
 * - the first label of a host, when it has six characters or more and holds a digit or a
 *   hyphen: it names the instance. A plain word (`staging`) is masked only within the host;
 * - the base64 of the Basic pairs of a role (`basicForms`): `user:password`,
 *   `client-id:client-secret` raw and form-encoded, and each name with `REDACTED`; in UTF-8
 *   and Latin-1, the standard and the URL-safe alphabets, with and without padding;
 * - the percent-encoded and the JSON-escaped form of a value, where they differ from it;
 * - `home`, the user's folder (its last part is usually the account name), as `~`.
 * A value shorter than eight characters is masked only where it stands alone: a user called
 * `admin` leaves `admin-fix`, `bm_admin_tools` and `Administrator` as they are.
 *
 * How: every place where a needle (a value or one of its forms) occurs is found, overlapping
 * ones included, and the union of those places is masked, each run of them as one `***`. So
 * where two values overlap neither hides the other (a client id that begins a secret leaves no
 * part of the secret), and every long needle is found in one pass over the text. The short
 * needles, those that must stand alone, are then looked for in a pass of their own over the text
 * with the long ones already masked, so a masked neighbour counts as an edge (`admin.<host>` is
 * `***.***`); and again over what that pass masked, only when a short needle that begins or ends
 * with a character a word is not made of could stand beside it. A text is read twice, and once
 * more per short needle at the very most; the test against the per-value masker this replaced
 * holds it to masking at least what that one did.
 */
export function createMasker(home?: string) {
  const values = new Set<string>()
  const hosts = new Set<string>()
  /** The finders of everything remembered; rebuilt only when a value is added or becomes a host. */
  let finders: Finders = { long: null, short: null, shortCount: 0, opens: new Set(), closes: new Set() }
  let stale = false
  let compiled = 0

  /**
   * Two finders for everything remembered: one for the needles that count anywhere, one for those
   * that count only where they stand alone. Each joins its needles into one alternation, the
   * longest first (`findAll`). Null where there is no needle of the kind. With them, the
   * characters a word is not made of that begin a short needle (`opens`) and end one (`closes`).
   */
  function compile(): typeof finders {
    const needles = new Map<string, { text: string; anyCase: boolean; alone: boolean }>()
    const add = (text: string, anyCase: boolean, alone: boolean) => {
      const key = anyCase ? text.toLowerCase() : text
      const same = needles.get(key)
      // The widest reading wins: any case over exact, anywhere over alone.
      if (text) needles.set(key, { text, anyCase: anyCase || !!same?.anyCase, alone: alone && (same?.alone ?? true) })
    }
    for (const value of values) {
      const host = hosts.has(value)
      const alone = value.length < LONG_VALUE
      add(value, host, alone)
      const encoded = percentEncoded(value)
      // The hexadecimal digits of an encoded character come in either case.
      if (encoded !== value) add(encoded, true, alone)
      const escaped = JSON.stringify(value).slice(1, -1)
      if (escaped !== value) add(escaped, host, alone)
      const label = host ? value.split('.')[0] : ''
      if (namesInstance(label) && label !== value) add(label, true, label.length < LONG_VALUE)
    }
    const finder = (alone: boolean): RegExp | null => {
      const alternatives = [...needles.values()]
        .filter((needle) => needle.alone === alone)
        .sort((a, b) => b.text.length - a.text.length)
        .map(({ text, anyCase }) => {
          const body = anyCase ? anyCaseSource(text) : escapeRegExp(text)
          return alone ? `${ALONE_BEFORE}${body}${ALONE_AFTER}` : body
        })
      return alternatives.length ? new RegExp(alternatives.join('|'), 'gu') : null
    }
    const short = [...needles.values()].filter((needle) => needle.alone)
    const edges = (pick: (chars: string[]) => string | undefined) =>
      new Set(short.map(({ text }) => pick([...text]) ?? '').filter((char) => char && !WORD_CHARACTER.test(char)))
    return { long: finder(false), short: finder(true), shortCount: short.length, opens: edges((chars) => chars[0]), closes: edges((chars) => chars.at(-1)) }
  }

  /** The parts of `text` to mask, in order, apart from each other. */
  function spans(text: string): Span[] {
    if (stale) {
      finders = compile()
      stale = false
      compiled++
    }
    const { long, short, shortCount, opens, closes } = finders
    const stars = (length: number) => '*'.repeat(length)
    let found = long ? union([], findAll(long, text)) : []
    let scanned = found.length ? replaced(text, found, stars) : text
    /**
     * Whether a needle masked at `[start, end]` can let a short needle right beside it stand alone
     * now: only one that begins (or ends) with a character a word is not made of, since the short
     * needle masked stood alone itself, so what follows it is no such character. A short needle
     * holding a star could stand on stars anywhere, so with one every round is run.
     */
    const opensBeside = (start: number, end: number) => {
      if (opens.has('*') || closes.has('*')) return true
      const after = charFrom(scanned, end)
      if (opens.has(after) || (after === '.' && opens.has(charFrom(scanned, end + 1)))) return true
      const before = charBefore(scanned, start)
      return closes.has(before) || (before === '.' && closes.has(charBefore(scanned, start - 1)))
    }
    // Each round looks again with what was masked so far as stars, an edge for a short needle
    // beside it. As many rounds as short needles find at least what masking one needle after
    // another found (the per-value masker this replaced); a round that adds nothing, or adds
    // nothing a short needle could stand beside, ends it.
    let more = short ? findAll(short, scanned) : []
    for (let round = 0; more.length && round < shortCount; round++) {
      const next = union(found, more)
      if (covered(next) === covered(found)) break
      found = next
      const opened = (opens.size > 0 || closes.size > 0) && more.some(([start, end]) => opensBeside(start, end))
      if (!opened || round + 1 >= shortCount) break
      scanned = replaced(text, found, stars)
      more = findAll(short as RegExp, scanned)
    }
    return found
  }

  const root = home?.replace(/[\\/]+$/, '')
  const homePattern = root && root.length > 1 ? new RegExp(escapeRegExp(root).replace(/\\\\|\//g, '[\\\\/]'), 'gi') : null

  return {
    /** Adds the values of one role, as dw.json has them. The host is the one b2c is sent to. */
    remember(vars: B2cEnvironment): void {
      const keep = (value: string, host: boolean) => {
        if (!values.has(value) || (host && !hosts.has(value))) stale = true
        values.add(value)
        if (host) hosts.add(value)
      }
      for (const [variable, value] of Object.entries(vars)) if (value) keep(value, variable === 'SFCC_SERVER')
      for (const form of basicForms(vars)) keep(form, false)
    },
    /**
     * `text` without its ANSI escape sequences, with everything remembered masked. Anything that
     * is not a text comes back as it is.
     */
    mask(text: string): string {
      if (typeof text !== 'string') return text
      const plain = stripAnsi(text)
      const out = replaced(plain, spans(plain), () => '***')
      return homePattern ? out.replace(homePattern, '~') : out
    },
    /**
     * The parts of `text`, taken as it is (ANSI escapes are not stripped), that `mask` hides: in
     * order, as `[start, end]`, those that touch already joined. For the tests.
     */
    spans(text: string): Span[] {
      return spans(text)
    },
    /** How many times the finders have been built: once per change of the values, for the tests. */
    get compiled(): number {
      return compiled
    }
  }
}

/**
 * How deep a JSON line of stderr is walked. b2c's events are a few levels deep; a line nested
 * further (twenty thousand brackets would overflow the stack) arrives as its text, each of its
 * strings masked (`maskJsonText`).
 */
export const MAX_JSON_DEPTH = 100

/** Thrown inside `maskDeep` when a value is nested past `MAX_JSON_DEPTH`. */
class TooDeep extends Error {}

/**
 * A parsed JSON value with every string in it passed through `mask`, keys included (a host can
 * be the key of a map as well as a value). Two keys that mask alike are both kept, the later one
 * numbered. Throws `TooDeep` past `MAX_JSON_DEPTH` levels, before the stack runs out.
 */
function maskDeep(value: unknown, mask: (text: string) => string, depth = 0): unknown {
  if (typeof value === 'string') return mask(value)
  if (!value || typeof value !== 'object') return value
  if (depth >= MAX_JSON_DEPTH) throw new TooDeep()
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, mask, depth + 1))
  const used = new Set<string>()
  const entries: [string, unknown][] = []
  for (const [key, item] of Object.entries(value)) {
    const masked = mask(key)
    let name = masked
    for (let count = 2; used.has(name); count++) name = `${masked} ${count}`
    used.add(name)
    entries.push([name, maskDeep(item, mask, depth + 1)])
  }
  return Object.fromEntries(entries)
}

/** A string of a JSON text, quotes and escapes included. Linear: its two branches never overlap. */
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g

/**
 * The text of a JSON line too deep to walk, masked as the walk would mask it: each of its
 * strings, keys included, is decoded, masked and encoded again. Masked as the raw text, a short
 * value right after an escape (`\n`, `\t`, `é`) would follow a letter or a digit, no longer
 * stand alone, and go through. Linear, with no recursion; a string seen twice is masked once.
 */
function maskJsonText(text: string, mask: (text: string) => string): string {
  const seen = new Map<string, string>()
  return text.replace(JSON_STRING, (token) => {
    let masked = seen.get(token)
    if (masked === undefined) {
      try {
        masked = JSON.stringify(mask(JSON.parse(token) as string))
      } catch {
        masked = mask(token)
      }
      seen.set(token, masked)
    }
    return masked
  })
}

/**
 * One whole line of stderr as the event a caller gets: its JSON masked when the line parses and
 * is no deeper than `MAX_JSON_DEPTH`, else its text with each of its strings masked. A line
 * that is not JSON loses its ANSI escape sequences, then is masked. Never throws on what b2c
 * printed.
 */
export function maskedEvent(line: string, mask: (text: string) => string): B2cEvent {
  const json = parseJson(line)
  if (json === undefined) return { text: mask(line) }
  try {
    return { json: maskDeep(json, mask) }
  } catch {
    // Too deep to walk, or anything else a hostile line could cause: the text, masked string by string.
    return { text: maskJsonText(line, mask) }
  }
}

/**
 * b2c's error message from its stderr: the last line that parses as `{ error: { message } }`,
 * else the text of the last `ERROR:` line, else null.
 */
export function errorMessageOf(stderr: string): string | null {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const parsed = parseJson(lines[i]) as { error?: { message?: unknown } } | undefined
    if (parsed && typeof parsed.error?.message === 'string') return parsed.error.message
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(/^ERROR:\s*(.*)$/)
    if (match) return match[1]
  }
  return null
}

/** The version in `@salesforce/b2c-cli/2.11.0 win32-x64 node-v24` (or a bare `2.11.0`). */
export function parseVersion(text: string): string | null {
  const named = text.match(/b2c-cli\/(\d+\.\d+\.\d+[\w.+-]*)/)
  if (named) return named[1]
  return text.match(/\b(\d+\.\d+\.\d+[\w.+-]*)/)?.[1] ?? null
}

/** Calls `onLine` with each complete line written to a stream, then the rest at `flush`. */
function lineSplitter(onLine: (line: string) => void) {
  let pending = ''
  return {
    push(text: string) {
      pending += text
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line)
    },
    flush() {
      if (pending.trim()) onLine(pending)
      pending = ''
    }
  }
}

function defaultKillTree(child: ChildLike): void {
  // Killing cmd.exe leaves the shim's node process running: end the whole tree.
  if (process.platform === 'win32' && child.pid) {
    const killer = nodeSpawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.on('error', () => child.kill())
  } else {
    child.kill()
  }
}

/**
 * Decodes the chunks of one stream as one text. A pipe cuts its output anywhere, so a character
 * of several bytes can arrive in two chunks: its first bytes are kept until the rest comes,
 * where decoding each chunk alone would give replacement characters.
 */
function streamDecoder() {
  const decoder = new TextDecoder('utf-8')
  return {
    push: (chunk: Chunk): string => (typeof chunk === 'string' ? decoder.decode() + chunk : decoder.decode(chunk, { stream: true })),
    /** What is left when the stream ends: nothing, unless it stopped in the middle of a character. */
    end: (): string => decoder.decode()
  }
}

function bytesOf(chunk: Chunk): Uint8Array {
  return typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
}

/** A thrown error's code when it is one (`ENOENT`, `ERR_INVALID_ARG_VALUE`), never its message. */
function codeOfThrown(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'error'
}

// ---------------------------------------------------------------------------------------------
// The runner

/**
 * What core holds beside what a piece is given: the executable the b2c to run is, found as a call
 * would find it (the `b2cPath` setting, else PATH and PATHEXT) without starting it; null with none.
 */
export type CoreB2c = B2c & { executable(): Promise<string | null> }

export function createB2c(deps: B2cDeps): CoreB2c {
  const platform = deps.platform ?? process.platform
  const baseEnv = deps.env ?? process.env
  const spawn: Spawner = deps.spawn ?? ((file, args, options) => nodeSpawn(file, args, options))
  const isFile = deps.isFile ?? defaultIsFile
  const isDirectory = deps.isDirectory ?? defaultIsDirectory
  const killTree = deps.killTree ?? defaultKillTree
  const log = deps.log ?? (() => {})
  const home = deps.homedir ?? homedir()
  const pipeGraceMs = deps.pipeGraceMs ?? DEFAULT_PIPE_GRACE_MS

  /**
   * Every value read from a dw.json since the worker started, whichever workspace it came from:
   * masking must not depend on the workspace focused at the moment a text is masked.
   */
  const masker = createMasker(home)
  let everRead = false
  const choices = deps.choices ?? memoryChoices()
  const sandboxListeners = new Set<() => void>()

  /** Every role's values and every other sandbox's (`configs`, chosen or not): what is masked and refused. */
  function varsOf(config: LoadedConfig): B2cEnvironment[] {
    return [...ROLES.map((each) => config.roles[each].vars), ...config.others]
  }

  /** Every value the file holds, of every role and every sandbox it lists: none of them may be in an argument. */
  function valuesOf(config: LoadedConfig): string[] {
    // The base64 forms of its Basic pairs count too: they are masked, so they may not go in an argument.
    return varsOf(config)
      .flatMap((vars) => [...Object.values(vars), ...basicForms(vars)])
      .filter((value): value is string => !!value)
  }

  /** A folder as compared: absolute, one kind of slash, no trailing one, in one case on Windows. */
  function folderKey(path: string): string {
    const absolute = platform === 'win32' ? win32.resolve(path) : resolvePath(path)
    const plain = absolute.replace(/\\/g, '/').replace(/\/+$/, '')
    return platform === 'win32' ? plain.toLowerCase() : plain
  }

  /** Refuses a named folder that is neither a listed local workspace nor the main checkout of one. */
  async function checkRoot(root: string): Promise<void> {
    const known = deps.knownRoots ? await deps.knownRoots().catch(() => [] as string[]) : []
    const wanted = folderKey(root)
    for (const folder of known) {
      if (folderKey(folder) === wanted) return
      const main = await mainCheckoutOf(folder, deps.fs).catch(() => null)
      if (main && folderKey(main) === wanted) return
    }
    throw new B2cError('config_root_refused')
  }

  /** The file of `choice.configRoot` when the caller names one, else of the folder `configRoot()` names now. */
  async function readConfig(choice: ConfigChoice = {}): Promise<LoadedConfig> {
    if (typeof choice.configRoot === 'string') await checkRoot(choice.configRoot)
    const root = choice.configRoot !== undefined ? choice.configRoot : await deps.configRoot()
    // The sandbox chosen for that file, kept by its folder: the worktrees that share a file share it.
    const sandbox = (folder: string) => choices.get(folderKey(folder))
    // The suffixes of the project that folder belongs to, never of the one worked on now: a call
    // that names a folder reads that project's keys, whatever the focus did since the operation
    // began. A project that cannot be told reads nothing (`settings_unavailable`).
    let suffixes: Suffixes
    try {
      suffixes = await deps.settings.suffixes({ configRoot: root })
    } catch {
      throw new B2cError('settings_unavailable')
    }
    const config = await loadConfig({ root, suffixes, sandbox }, deps.fs)
    for (const vars of varsOf(config)) masker.remember(vars)
    everRead = true
    return config
  }

  /**
   * Guard, flags, credentials, arguments, the folder and the command to spawn; throws a B2cError
   * before any start.
   */
  /** The id of the sandbox role's host in one read of the file; null when it has no host. */
  async function idOf(config: LoadedConfig): Promise<string | null> {
    const host = config.roles.sandbox.vars.SFCC_SERVER?.trim().toLowerCase()
    if (!host) return null
    return createHash('sha256').update(`${await choices.salt()}\n${host}`).digest('hex')
  }

  /**
   * The token of the configuration file `config` was read from: an opaque value of its folder (a
   * salted hash, never the path), so a request can say which file it was made for. Null with none.
   */
  async function fileTokenOf(config: LoadedConfig): Promise<string | null> {
    if (config.folder === null) return null
    return createHash('sha256').update(`${await choices.salt()}\nfile\n${folderKey(config.folder)}`).digest('hex')
  }

  async function prepare(args: readonly string[], options: { role?: Role; cwd?: string; sandboxId?: string } & ConfigChoice, flag: '--json' | '--jsonl' | null) {
    const { role } = options
    const verdict = guard(args, role)
    if (!verdict.ok) throw new B2cError(verdict.code)
    // `--version` is a command of its own, not a flag any other command may carry.
    const flagAt = commandOf(args) === '--version' ? -1 : refusedFlag(args)
    if (flagAt !== -1) throw new B2cError('flag_not_allowed', { argument: flagAt })
    // A command that needs no role (`--version`, `docs`) gets no credentials, so it needs nothing of
    // a dw.json: no file is read for it, nor the project's settings (which Orca may not be able to
    // tell yet, at the worker's start). A folder it names is still refused unless Orca lists it, and
    // what it prints is masked with every value read so far, as before.
    if (!verdict.needsRole && typeof options.configRoot === 'string') await checkRoot(options.configRoot)
    const config = verdict.needsRole ? await readConfig(options) : null
    const mask = masker.mask
    let vars: B2cEnvironment = {}
    let clientAuthMethod: ClientAuthMethod | undefined
    if (config && role) {
      const known = valuesOf(config)
      if (config.state === 'invalid') throw new B2cError('config_invalid')
      const own = config.roles[role]
      if (own.state === 'absent') throw new B2cError('role_not_configured')
      // Without usable credentials b2c would fall back to a browser sign-in: never start it.
      if (own.state === 'incomplete') throw new B2cError(own.reason ?? 'credentials_missing')
      vars = own.vars
      clientAuthMethod = own.clientAuthMethod
      // Checked on this read, the one whose variables b2c gets: no other read can come between.
      if (options.sandboxId !== undefined && (role !== 'sandbox' || (await idOf(config)) !== options.sandboxId)) throw new B2cError('sandbox_changed')
      const valueAt = argumentWithValue(args, known)
      if (valueAt !== -1) throw new B2cError('unsafe_argument', { argument: valueAt })
    }
    const executable = await resolveExecutable(await deps.settings.b2cPath(), { platform, env: baseEnv, isFile })
    if (!executable) throw new B2cError('b2c_not_found')
    const command = commandFor(executable, withFlag(args, flag), { platform, env: baseEnv })
    const cwd = options.cwd || home
    if (!(await isDirectory(cwd))) throw new B2cError('cwd_not_found')
    const env = childEnvironment(baseEnv, vars, { platform, homedir: home, role: verdict.needsRole ? role : undefined, clientAuthMethod })
    const label = `b2c ${topicOf(args)}${verdict.needsRole && role ? ` (${role})` : ''}`
    // What the runner writes to the log goes through the mask too, whatever it comes to hold.
    return { command, env, cwd, mask, say: (message: string) => log(mask(`${label}: ${message}`)) }
  }

  type Prepared = Awaited<ReturnType<typeof prepare>>

  /** Starts the process. Whatever `spawn` throws names the offending value: only its code is kept. */
  function launch(prepared: Prepared, stdin: 'ignore' | 'pipe'): ChildLike {
    try {
      return spawn(prepared.command.file, prepared.command.args, {
        cwd: prepared.cwd,
        env: prepared.env,
        windowsVerbatimArguments: prepared.command.verbatim,
        windowsHide: true,
        stdio: [stdin, 'pipe', 'pipe']
      })
    } catch (error) {
      prepared.say(`could not start (${codeOfThrown(error)})`)
      throw new B2cError('b2c_failed', { spawned: false })
    }
  }

  /** Why a process could not start: a folder that went away gives the same ENOENT as a file. */
  async function startFailure(prepared: Prepared, error: { code?: string }): Promise<StartFailure> {
    if (error.code !== 'ENOENT') return 'b2c_failed'
    return (await isDirectory(prepared.cwd)) ? 'b2c_not_found' : 'cwd_not_found'
  }

  const api: CoreB2c = {
    async run(args, options = {}) {
      let prepared: Prepared
      try {
        prepared = await prepare(args, options, '--json')
      } catch (error) {
        throw beforeStart(error)
      }
      if (options.signal?.aborted) throw new B2cError('aborted', { spawned: false })
      const child = launch(prepared, 'ignore')
      let stdout = ''
      let stderr = ''
      const out = streamDecoder()
      const err = streamDecoder()
      child.stdout?.on('data', (chunk) => {
        const text = out.push(chunk)
        if (stdout.length < MAX_OUTPUT_CHARS) stdout += text
      })
      child.stderr?.on('data', (chunk) => {
        const text = err.push(chunk)
        if (stderr.length < MAX_OUTPUT_CHARS) stderr += text
      })
      return new Promise<RunResult>((resolve, reject) => {
        let settled = false
        const finish = (outcome: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', onAbort)
          outcome()
        }
        // A stopped tree can keep its pipes open for a while: answer as soon as the kill is sent.
        const stop = (code: B2cErrorCode) => {
          if (settled) return
          killTree(child)
          prepared.say(`stopped (${code})`)
          finish(() => reject(new B2cError(code, { spawned: true })))
        }
        const timer = setTimeout(() => stop('b2c_timeout'), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
        const onAbort = () => stop('aborted')
        options.signal?.addEventListener('abort', onAbort, { once: true })
        // A process that could not start also closes: the failure is reported once, as itself.
        let failed = false
        child.on('error', (error) => {
          if (failed) return
          failed = true
          prepared.say(`could not start (${codeOfThrown(error)})`)
          // A process that never ran has no pid (Node's own sign of a spawn that failed).
          const ran = child.pid !== undefined
          void startFailure(prepared, error).then((code) => finish(() => reject(new B2cError(code, { spawned: ran }))))
        })
        child.on('close', (code) => {
          if (failed) return
          const exitCode = code ?? -1
          prepared.say(`exit ${exitCode}`)
          finish(() => {
            stdout += out.end()
            stderr += err.end()
            if (exitCode === 0) {
              resolve({ stdout, stderr, json: parseJson(stdout) })
            } else {
              const message = errorMessageOf(stderr)
              reject(new B2cError('b2c_failed', { exitCode, detail: message === null ? null : prepared.mask(message), spawned: true }))
            }
          })
        })
      })
    },

    async start(args, options = {}) {
      let prepared: Prepared
      try {
        prepared = await prepare(args, options, options.jsonl ? '--jsonl' : null)
      } catch (error) {
        throw beforeStart(error)
      }
      if (options.signal?.aborted) throw new B2cError('aborted', { spawned: false })
      const child = launch(prepared, 'pipe')
      let done = false
      let stdinOpen = !!child.stdin
      let grace: ReturnType<typeof setTimeout> | undefined
      const lines = lineSplitter((line) => options.onEvent?.(maskedEvent(line, prepared.mask)))
      const decoder = streamDecoder()
      // Both streams are read whether or not anyone listens: a full pipe would block the process.
      child.stderr?.on('data', (chunk) => {
        if (!done) lines.push(decoder.push(chunk))
      })
      child.stdout?.on('data', (chunk) => {
        if (!done) options.onStdout?.(bytesOf(chunk))
      })
      // Writing to a process that has ended fails later, as an event: it must not be uncaught.
      child.stdin?.on('error', () => {
        stdinOpen = false
      })
      let resolveExit: (value: Exit) => void = () => {}
      const exited = new Promise<Exit>((resolve) => {
        resolveExit = resolve
      })
      const end = (exitCode: number | null, stopped: boolean, reason?: StartFailure) => {
        if (done) return
        // What the pipe still held is handed over first; then nothing more is.
        lines.push(decoder.end())
        lines.flush()
        done = true
        stdinOpen = false
        clearTimeout(grace)
        options.signal?.removeEventListener('abort', stop)
        prepared.say(stopped ? 'stopped' : reason ? `failed (${reason})` : `exit ${exitCode ?? -1}`)
        resolveExit(reason ? { exitCode, stopped, reason } : { exitCode, stopped })
      }
      function stop() {
        if (done) return
        killTree(child)
        end(null, true)
      }
      options.signal?.addEventListener('abort', stop, { once: true })
      // A process that could not start has no exit code: `exited` says why instead, at once and
      // without waiting for pipes that will never carry anything. It also closes: the failure is
      // reported once, as itself.
      let failed = false
      child.on('error', (error) => {
        if (done || failed) return
        failed = true
        prepared.say(`could not start (${codeOfThrown(error)})`)
        void startFailure(prepared, error).then((reason) => end(null, false, reason))
      })
      // The process has ended but its pipes may still hold output: wait for them to close, though
      // not for long, since the pipes of a tree that left a process behind stay open.
      let exitCode: number | null = null
      child.on('exit', (code) => {
        if (done || failed || grace) return
        exitCode = code
        grace = setTimeout(() => end(code, false), pipeGraceMs)
      })
      child.on('close', (code) => {
        if (!failed) end(exitCode ?? code, false)
      })
      return {
        exited,
        write(data) {
          if (done || !stdinOpen || !child.stdin) return false
          try {
            child.stdin.write(data)
            return true
          } catch {
            stdinOpen = false
            return false
          }
        },
        end() {
          if (!stdinOpen || !child.stdin) return
          stdinOpen = false
          try {
            child.stdin.end()
          } catch {
            // Already closed.
          }
        },
        stop
      }
    },

    async version(options = {}) {
      const result = await api.run(['--version'], { timeoutMs: VERSION_TIMEOUT_MS, ...(options.signal ? { signal: options.signal } : {}) })
      return parseVersion(result.stdout)
    },

    async executable() {
      return resolveExecutable(await deps.settings.b2cPath(), { platform, env: baseEnv, isFile })
    },

    async instances(options = {}) {
      const config = await readConfig(options)
      const instances = {} as Record<Role, RoleState>
      for (const role of ROLES) instances[role] = config.roles[role].state
      return { config: config.state, instances, sandbox: { names: [...config.sandboxes], chosen: config.chosen, file: await fileTokenOf(config), plain: config.plainName } }
    },

    async sandboxId(options = {}) {
      try {
        return await idOf(await readConfig(options))
      } catch {
        return null
      }
    },

    async chooseSandbox(name, options = {}) {
      const config = await readConfig(options)
      if (config.folder === null || config.state !== 'ok') throw new B2cError('sandbox_not_found')
      // Made for another file than the one this call reads (the workspace worked on changed since
      // its names were shown): refused, so a name never lands in a file it was not chosen for.
      if (options.file !== undefined && options.file !== (await fileTokenOf(config))) throw new B2cError('sandbox_file_changed')
      // Only a name the file lists; the plain keys at any time.
      if (name !== null && !config.sandboxes.includes(name)) throw new B2cError('sandbox_not_found')
      if (!(await choices.set(folderKey(config.folder), name))) return
      log(`the sandbox role now reads ${name === null ? 'the plain keys' : 'an entry of configs'}`)
      for (const listener of [...sandboxListeners]) {
        try {
          listener()
        } catch {
          // A listener's failure is its own: the others still hear the change.
        }
      }
    },

    onSandboxChanged(listener) {
      sandboxListeners.add(listener)
      return { dispose: () => void sandboxListeners.delete(listener) }
    },

    async hasConfig(root) {
      try {
        return await hasConfigFile(root, isFile, deps.fs)
      } catch {
        return false
      }
    },

    async mask(text) {
      // Whatever b2c printed, it printed after the runner read the file it was started with. The
      // file is read here only when nothing has been read yet since the worker started.
      if (!everRead) await readConfig()
      return masker.mask(text)
    },

    async configFolder(root) {
      await checkRoot(root)
      return configFolderOf(root, deps.fs)
    },

    async isHost(role, value, options = {}) {
      if (typeof value !== 'string' || !isRole(role)) return false
      try {
        const host = (await readConfig(options)).roles[role].vars.SFCC_SERVER
        return !!host && host.trim().toLowerCase() === value.trim().toLowerCase()
      } catch {
        return false
      }
    }
  }
  return api
}
