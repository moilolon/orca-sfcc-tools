// Fails when the built site (scripts/build-site.ts) holds what must never be published: a local
// path, a name of the machine that built it, or a host other than those the site links to on
// purpose. Run by the Pages workflow after the build, before the upload; locally,
// `npm run docs:check`.
//
// Nothing to look for is written here: what is forbidden is read from the machine when the check
// runs (the user's name, the home folder, the temporary folder, the checkout's path and the names
// of the folders it sits in, but for generic ones), plus any name CHECK_SITE_FORBIDDEN lists, one
// per line or separated by `;`. Every text file of the site is read, and the data TypeDoc packs
// into its scripts (the navigation, search and hierarchy, deflated and base64-encoded) once
// unpacked; a text is read as written and with its escapes undone (JSON's `\\` and `\/`,
// `\u002f`, percent-encoding), so an escaped path is a path. What it reports is the file, the line
// and the rule broken, never the text that broke it: the workflow's log is public.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import { inflateSync } from 'node:zlib'
import { docsRoot, REPO_ROOT, siteDir } from './docs-paths.ts'

/** The hosts the site may name: invented ones, GitHub, Salesforce's documentation, the catalog. */
const ALLOWED_HOSTS: RegExp[] = [
  /^(?:[a-z0-9-]+\.)*example\.com$/,
  /^github\.com$/,
  /^moilolon\.github\.io$/,
  /^developer\.salesforce\.com$/,
  /^help\.salesforce\.com$/,
  /^orca\.dev$/
]

/** An XML namespace is a name, not a link: SVG's, XLink's and XHTML's are allowed anywhere. */
const XML_NAMESPACE = /http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml)(?![\w/.-])/g

/**
 * Hosts the files of TypeDoc's own theme name in comments, kept as TypeDoc ships them: the search
 * library's home and the stemmer it credits (main.js), a CSS reference (style.css). Allowed in
 * those files only, by their path in the site.
 */
export const THEME_HOSTS: Record<string, readonly string[]> = {
  'reference/assets/main.js': ['lunrjs.com', 'tartarus.org'],
  'reference/assets/style.css': ['developer.mozilla.org']
}

/** The files of the reference that must hold packed data, by their path in the site. */
export const PACKED_FILES = ['reference/assets/navigation.js', 'reference/assets/search.js', 'reference/assets/hierarchy.js']

const PATH_RULES: { rule: string; pattern: RegExp }[] = [
  // A drive letter; `C:\…`, a placeholder that a comment writes for any path, names none.
  { rule: 'a drive letter', pattern: /(?<![\p{L}\p{N}])[A-Za-z]:[\\/](?![\\/]*…)/gu },
  {
    rule: 'a local folder',
    pattern: /[\\/](?:home|Users|tmp|private[\\/]var|var[\\/]folders|opt|mnt|root|Documents and Settings)[\\/]/gi
  }
]

// A scheme of two letters or more: `C://` is a drive, not a scheme.
const URL_HOST = /\b[a-z][a-z0-9+.-]+:\/\/([^/\s"'<>)\\?#:]+)/gi
const BARE_HOST = /(?<![\w.@/\\$-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,24})(?![\w-])/gi

/** Endings of more than two letters that make a bare name a host. */
const HOST_ENDINGS = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'int', 'info', 'biz', 'dev', 'cloud', 'shop', 'store',
  'online', 'site', 'tech', 'xyz', 'local', 'internal', 'corp', 'lan'
])

/**
 * Two-letter endings that are code, not countries: a property (`item.id`, `x.is`), a file type
 * (`main.js`, `README.md`) or a unit. Every other two-letter ending makes a bare name a host.
 */
const CODE_ENDINGS = new Set([
  'id', 'is', 'in', 'at', 'to', 'do', 'as', 'by', 'no', 'on', 'or', 'of', 'if', 'me', 'up',
  'js', 'ts', 'md', 'sh', 'py', 'pl', 'rs', 'cc', 'so', 'ps', 'gs', 're', 'ms', 'fn', 'el', 'ui',
  'db', 'ok', 'go', 'cs', 'kt', 'rb', 'mk', 'gz', 'xs', 'sm', 'lg', 'xl', 'px', 'em', 'vh', 'vw'
])

/** Folder names that say nothing of whose machine it is. */
const GENERIC_NAMES = new Set([
  'users', 'user', 'home', 'root', 'documents', 'desktop', 'downloads', 'appdata', 'local',
  'roaming', 'temp', 'tmp', 'var', 'opt', 'mnt', 'private', 'folders', 'library', 'caches',
  'src', 'source', 'sources', 'repos', 'repositories', 'projects', 'code', 'dev', 'git', 'github',
  'work', 'workspace', 'workspaces', '_work', '_temp', 'runner', 'runners', 'actions-runner',
  '.claude', 'worktrees', 'orca-sfcc-tools-docs', 'site', 'toolchain', 'reference'
])

/** Names that are public by being this repository's: never forbidden. */
const PUBLIC_NAMES = new Set(['orca-sfcc-tools', 'moilolon'])

/** A value that must not appear: a path in any letter case, or a name as a whole word. */
export type Forbidden = { value: string; kind: 'path' | 'name'; caseSensitive: boolean }

export type Finding = { line: number; rule: string }

/** A host the site may name, in any letter case. */
export function allowedHost(host: string, alsoAllowed: readonly string[] = []): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  return ALLOWED_HOSTS.some((pattern) => pattern.test(name)) || alsoAllowed.includes(name)
}

/** Whether a bare dotted name (`shop.invented.it`, `item.id`) is a host by its ending. */
export function hostEnding(ending: string): boolean {
  if (ending !== ending.toLowerCase()) return false
  return ending.length === 2 ? !CODE_ENDINGS.has(ending) : HOST_ENDINGS.has(ending)
}

/**
 * A text with its escapes undone, its lines kept: percent-encoding (UTF-8),`\u002f`
 * and `\u005c`, JSON's `\/` and a run of backslashes read as one.
 */
export function unescaped(text: string): string {
  return text
    .replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run).replace(/[\r\n]/g, ' ')
      } catch {
        return run
      }
    })
    .replace(/\\u002f/gi, '/')
    .replace(/\\u005c/gi, '\\')
    .replace(/\\+\//g, '/')
    .replace(/\\{2,}/g, '\\')
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function forbiddenPattern({ value, kind, caseSensitive }: Forbidden): RegExp {
  const flags = caseSensitive ? 'gu' : 'giu'
  if (kind === 'name') return new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegExp(value)}(?![\\p{L}\\p{N}_-])`, flags)
  // A path with either separator.
  const body = value.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+')
  return new RegExp(body, flags)
}

/**
 * What one text breaks, each by its line and rule. `forbidden` are the paths and names of the
 * machine (`forbiddenOf`); `alsoAllowed`, hosts allowed in this text only.
 */
export function findLeaks(
  text: string,
  forbidden: readonly Forbidden[] = [],
  alsoAllowed: readonly string[] = []
): Finding[] {
  const findings: Finding[] = []
  const scanned = unescaped(text).replace(XML_NAMESPACE, (match) => ' '.repeat(match.length))
  const add = (index: number, rule: string) => findings.push({ line: lineAt(scanned, index), rule })
  for (const { rule, pattern } of PATH_RULES) {
    for (const match of scanned.matchAll(pattern)) add(match.index, rule)
  }
  for (const match of scanned.matchAll(URL_HOST)) {
    if (!allowedHost(match[1], alsoAllowed)) add(match.index, 'a host not allowed')
  }
  for (const match of scanned.matchAll(BARE_HOST)) {
    if (hostEnding(match[1]) && !allowedHost(match[0], alsoAllowed)) add(match.index, 'a host not allowed')
  }
  for (const entry of forbidden) {
    const rule = entry.kind === 'path' ? "a path of this machine" : "a name of this machine"
    for (const match of scanned.matchAll(forbiddenPattern(entry))) add(match.index, rule)
  }
  return findings.sort((a, b) => a.line - b.line)
}

/**
 * The paths and names of the machine that must not appear: its user's name and home folder, the
 * temporary folder, the checkout, the build's folder, and the name of every folder these sit in
 * but for generic ones; then the names `extra` lists (CHECK_SITE_FORBIDDEN).
 */
export function forbiddenOf(machine: {
  user: string
  home: string
  paths: readonly string[]
  extra?: string
}): Forbidden[] {
  const out: Forbidden[] = []
  const names = new Set<string>()
  const addName = (name: string, caseSensitive: boolean) => {
    const value = name.trim()
    const lower = value.toLowerCase()
    if (value.length < 3 || /^[A-Za-z]:$/.test(value) || GENERIC_NAMES.has(lower) || PUBLIC_NAMES.has(lower)) return
    if (names.has(lower)) return
    names.add(lower)
    out.push({ value, kind: 'name', caseSensitive })
  }
  addName(machine.user, false)
  addName(basename(machine.home), false)
  for (const path of [machine.home, ...machine.paths]) {
    if (path.split(/[\\/]+/).filter(Boolean).length < 2) continue
    out.push({ value: path, kind: 'path', caseSensitive: false })
    for (const part of path.split(/[\\/]+/)) addName(part, true)
  }
  for (const name of (machine.extra ?? '').split(/[\n;]+/)) addName(name, false)
  return out
}

/** The data TypeDoc packs into a script (`window.searchData = "<base64 of deflate>"`), unpacked. */
export function packedData(text: string): { data: string[]; failed: number } {
  const data: string[] = []
  let failed = 0
  for (const match of text.matchAll(/window\.\w+Data\s*=\s*"([^"]*)"/g)) {
    try {
      data.push(inflateSync(Buffer.from(match[1], 'base64')).toString('utf8'))
    } catch {
      failed++
    }
  }
  return { data, failed }
}

const TEXT_FILES = /\.(?:html|js|css|json|svg|txt|xml|md|map)$/i
const BINARY_FILES = /\.(?:png|jpe?g|gif|ico|webp|woff2?)$/i

function filesOf(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    return statSync(path).isDirectory() ? filesOf(path) : [path]
  })
}

/** Every problem of a built site, as `<file>[:<line>]: <rule>`, the file by its path in the site. */
export function checkSite(site: string, forbidden: readonly Forbidden[]): string[] {
  const problems: string[] = []
  const files = filesOf(site)
  const seen = new Set<string>()
  for (const file of files) {
    const name = relative(site, file).split(sep).join('/')
    seen.add(name)
    if (BINARY_FILES.test(file)) continue
    if (!TEXT_FILES.test(file)) {
      problems.push(`${name}: a file of a type the check does not read`)
      continue
    }
    const text = readFileSync(file, 'utf8')
    const allowed = THEME_HOSTS[name] ?? []
    for (const { line, rule } of findLeaks(text, forbidden, allowed)) problems.push(`${name}:${line}: ${rule}`)
    const packed = packedData(text)
    if (PACKED_FILES.includes(name) && packed.data.length === 0 && packed.failed === 0) problems.push(`${name}: no packed data found`)
    if (packed.failed > 0) problems.push(`${name}: packed data that cannot be decoded`)
    for (const data of packed.data) {
      for (const { rule } of findLeaks(data, forbidden, allowed)) problems.push(`${name} (packed data): ${rule}`)
    }
  }
  for (const name of PACKED_FILES) if (!seen.has(name)) problems.push(`${name}: missing`)
  return [...new Set(problems)]
}

function main(): void {
  const site = siteDir()
  if (!existsSync(site)) {
    console.error('check-site: no site to check: run npm run docs first')
    process.exit(1)
  }
  const forbidden = forbiddenOf({
    user: userInfo().username,
    home: homedir(),
    paths: [REPO_ROOT, resolve(tmpdir()), docsRoot(), process.env.RUNNER_TEMP ?? ''].filter(Boolean),
    extra: process.env.CHECK_SITE_FORBIDDEN
  })
  const problems = checkSite(site, forbidden)
  const count = filesOf(site).length
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem)
    console.error(`check-site: ${problems.length} problems in ${count} files`)
    process.exit(1)
  }
  console.log(`check-site: ${count} files, nothing found (${forbidden.length} paths and names of this machine looked for)`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main()
