// The code version each workspace uploads to, derived once and then kept per workspace id, so
// renaming the workspace does not orphan its version on the sandbox: the ticket its name holds
// (`ABC-1234`, with no prefix) when its project has ticket keys, else the ticket its branch holds,
// else `<prefix><workspace slug>`. Pure: no Node or Orca imports.

/** The prefix when the setting is empty or unusable. */
export const DEFAULT_PREFIX = 'ws-'

/** The longest slug, and the longest prefix kept; a code version is a folder name on WebDAV. */
export const MAX_SLUG = 40
export const MAX_PREFIX = 16

/**
 * The longest ticket key, the most keys kept (as the settings' `MAX_TICKET_KEY` and
 * `MAX_TICKET_KEYS`), and the most digits of a ticket's number: a ticket name is at most 21
 * characters.
 */
export const MAX_TICKET_KEY = 10
export const MAX_TICKET_KEYS = 10
export const MAX_TICKET_DIGITS = 10

/** The slug of a workspace that has no letter or digit in its name. */
const FALLBACK_SLUG = 'workspace'

/** A ticket key as kept: an ASCII letter, then ASCII letters or digits, upper case. */
const KEY = /^[A-Z][A-Z0-9]*$/
/** A word of a name: a run of letters and digits of any script, so a key is never part of a longer one. */
const WORD = /[\p{L}\p{N}]+/gu
const ASCII_WORD = /^[A-Za-z][A-Za-z0-9]*$/
const DIGITS = /^[0-9]+$/

/** How a project names new code versions: its prefix, and its ticket keys (none: no ticket counts). */
export type Naming = { prefix: string; ticketKeys: readonly string[] }

/**
 * Lower case letters, digits and single hyphens, with accents dropped (`Tienda Señor_2` gives
 * `tienda-senor-2`), at most `MAX_SLUG` characters and never starting or ending in a hyphen.
 */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/, '')
  return slug || FALLBACK_SLUG
}

/**
 * The prefix as the setting gives it, kept to letters, digits, `-` and `_` (nothing a shell or a
 * URL reads), at most `MAX_PREFIX` of them. Never empty: a value that is not a text, or holds none
 * of those characters, means the default, so a workspace name alone never names a version that
 * someone else created.
 */
export function prefixOf(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PREFIX
  return value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, MAX_PREFIX) || DEFAULT_PREFIX
}

/**
 * The ticket keys as the setting gives them: each a text of an upper case ASCII letter and then
 * upper case ASCII letters or digits, at most `MAX_TICKET_KEY` long, each once, at most
 * `MAX_TICKET_KEYS`; anything else is left out. None (the default) names no version after a ticket.
 */
export function ticketKeysOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const keys: string[] = []
  for (const key of value) if (typeof key === 'string' && key.length <= MAX_TICKET_KEY && KEY.test(key) && !keys.includes(key)) keys.push(key)
  return keys.slice(0, MAX_TICKET_KEYS)
}

/**
 * The first ticket `text` holds of one of `keys`, as `KEY-digits` with the key in upper case; null
 * when it holds none. A ticket is a key in any letter case, one hyphen and up to
 * `MAX_TICKET_DIGITS` digits, neither part of a longer word or number: a letter or digit of any
 * script on either side breaks it (`feature/abc-1234-fix` holds `ABC-1234`; `xabc-12`, `abc-12x`
 * and `1abc-12` hold none). The text is cut into words by one fixed pattern and each word compared
 * with the keys: no key is ever compiled into a pattern.
 */
export function ticketOf(text: string, keys: readonly string[]): string | null {
  if (keys.length === 0) return null
  const words = [...text.matchAll(WORD)]
  for (let i = 0; i + 1 < words.length; i++) {
    const key = words[i][0]
    const number = words[i + 1][0]
    const end = (words[i].index ?? 0) + key.length
    // The key, then exactly one hyphen, then the number.
    if (text[end] !== '-' || (words[i + 1].index ?? 0) !== end + 1) continue
    if (!ASCII_WORD.test(key) || !keys.includes(key.toUpperCase())) continue
    if (!DIGITS.test(number) || number.length > MAX_TICKET_DIGITS) continue
    return `${key.toUpperCase()}-${number}`
  }
  return null
}

/**
 * The name a workspace's version is derived from: the ticket its name holds, else the one its
 * branch holds, with no prefix; else `<prefix><slug of its name>`.
 */
export function baseNameOf(workspace: { name: string; branch?: string | null }, naming: Naming): string {
  const ticket = ticketOf(workspace.name, naming.ticketKeys) ?? (workspace.branch ? ticketOf(workspace.branch, naming.ticketKeys) : null)
  return ticket ?? `${naming.prefix}${slugOf(workspace.name)}`
}

/**
 * The one rule by which the piece compares two code version names, wherever it does (a name taken,
 * the version a list shows, the active one, the queue, the copies being deleted): in any letter
 * case, as Salesforce compares them, so `ABC-1234` and a listed `abc-1234` are one version.
 * `versionKey` is the form that rule compares; nothing else lower-cases a name.
 */
export function versionKey(name: string): string {
  return name.toLowerCase()
}

/** Whether two names are one code version (`versionKey`). */
export function sameVersion(a: string, b: string): boolean {
  return versionKey(a) === versionKey(b)
}

/**
 * The entry a `code list` answer gives for `name`: one spelled as `name`, else one that is the
 * same version in another letter case (`sameVersion`). Its `id` is the name as the sandbox spells
 * it, the one a command about that copy names.
 */
export function listedEntry<T extends { id?: unknown }>(listed: readonly T[], name: string): (T & { id: string }) | undefined {
  const named = listed.filter((item): item is T & { id: string } => typeof item.id === 'string')
  return named.find((item) => item.id === name) ?? named.find((item) => sameVersion(item.id, name))
}

/**
 * The name for a workspace that has none yet: its base name (`baseNameOf`), and `-2`, `-3`, … when
 * another workspace, or a version waiting to be deleted, already holds it (`sameVersion`).
 */
export function deriveName(workspace: { name: string; branch?: string | null }, naming: Naming, taken: Iterable<string>): string {
  const used = new Set([...taken].map(versionKey))
  const base = baseNameOf(workspace, naming)
  if (!used.has(versionKey(base))) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!used.has(versionKey(candidate))) return candidate
  }
}

/** The code versions kept per workspace id. */
export type VersionNames = Readonly<Record<string, string>>

/**
 * The workspace's code version: the one stored for its id, else a new one derived from its name
 * and branch. `names` is returned with it, holding the new one when there was none.
 */
export function versionFor(
  names: VersionNames,
  workspace: { id: string; name: string; branch?: string | null },
  naming: Naming,
  alsoTaken: Iterable<string> = []
): { name: string; names: VersionNames } {
  const stored = names[workspace.id]
  if (stored) return { name: stored, names }
  const name = deriveName(workspace, naming, [...Object.values(names), ...alsoTaken])
  return { name, names: { ...names, [workspace.id]: name } }
}
