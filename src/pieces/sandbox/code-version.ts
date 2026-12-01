// The code version each workspace uploads to, derived once and then kept per workspace id, so
// renaming the workspace does not orphan its version on the sandbox: the ticket its branch holds,
// else the one its name holds (`ABC-1234`, exactly, with no prefix), else `ws-<workspace slug>`.
// No setting names it. Pure: no Node or Orca imports.

/** The prefix of a workspace with no ticket: fixed, read from nowhere. */
export const DEFAULT_PREFIX = 'ws-'

/** The longest slug; a code version is a folder name on WebDAV. */
export const MAX_SLUG = 40

/**
 * The longest ticket key and the most digits of a ticket's number: a ticket name is at most 21
 * characters.
 */
export const MAX_TICKET_KEY = 10
export const MAX_TICKET_DIGITS = 10

/** The slug of a workspace that has no letter or digit in its name. */
const FALLBACK_SLUG = 'workspace'

/** A ticket's key: a capital letter, then capital letters or digits, two characters at least. */
const KEY = /^[A-Z][A-Z0-9]+$/
/** A word of a text: a run of letters and digits of any script, so a ticket is never part of a longer one. */
const WORD = /[\p{L}\p{N}]+/gu
const DIGITS = /^[0-9]+$/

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
 * The first ticket `text` holds, as it stands; null when it holds none. A ticket is a key (a
 * capital letter, then capital letters or digits, from 2 to `MAX_TICKET_KEY` characters), one
 * hyphen and 1 to `MAX_TICKET_DIGITS` digits, neither part of a longer run of letters or digits: a
 * letter or digit of any script on either side breaks it (`feature/ABC-1234-fix` holds `ABC-1234`;
 * `XABC-12` holds `XABC-12`, `ABC-12x` and `ABC-12٣` hold none). Lower case never counts:
 * `feature/abc-1234-fix` and `Abc-12` hold none. The text is cut into words by one fixed pattern.
 */
export function ticketOf(text: string): string | null {
  const words = [...text.matchAll(WORD)]
  for (let i = 0; i + 1 < words.length; i++) {
    const key = words[i][0]
    const number = words[i + 1][0]
    const end = (words[i].index ?? 0) + key.length
    // The key, then exactly one hyphen, then the number.
    if (text[end] !== '-' || (words[i + 1].index ?? 0) !== end + 1) continue
    if (key.length > MAX_TICKET_KEY || !KEY.test(key)) continue
    if (number.length > MAX_TICKET_DIGITS || !DIGITS.test(number)) continue
    return `${key}-${number}`
  }
  return null
}

/**
 * The name a workspace's version is derived from: the ticket its branch holds, else the one its
 * name holds, with no prefix; else `ws-<slug of its name>`. The branch first: it is what the work
 * was started under and what the ticket's tools link to, where the name in Orca's sidebar is often
 * shortened or reworded; a workspace whose branch and name hold different tickets gets the
 * branch's.
 */
export function baseNameOf(workspace: { name: string; branch?: string | null }): string {
  const ticket = (workspace.branch ? ticketOf(workspace.branch) : null) ?? ticketOf(workspace.name)
  return ticket ?? `${DEFAULT_PREFIX}${slugOf(workspace.name)}`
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
export function deriveName(workspace: { name: string; branch?: string | null }, taken: Iterable<string>): string {
  const used = new Set([...taken].map(versionKey))
  const base = baseNameOf(workspace)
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
  alsoTaken: Iterable<string> = []
): { name: string; names: VersionNames } {
  const stored = names[workspace.id]
  if (stored) return { name: stored, names }
  const name = deriveName(workspace, [...Object.values(names), ...alsoTaken])
  return { name, names: { ...names, [workspace.id]: name } }
}
