// Fails when the built site (site/, scripts/build-site.ts) holds what must never be published: a
// local path (a drive letter, `/home/`, `/Users/`, `Developer`), the name of an owner's checkout,
// a value of a `dw.json`, or a host other than those the site links to on purpose. Run by the
// Pages workflow after the build, before the upload; locally, `npm run docs:check`.
//
// It reads every text file of the site, and the data TypeDoc packs into its scripts (the
// navigation, search and hierarchy, deflated and base64-encoded) once unpacked. What it reports is
// the file, the line and the rule broken, never the text that broke it: the workflow's log is
// public. The values of a `dw.json` are read only from the one at the repository's root, when
// there is one (none in the workflow), and only to look for them.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'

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
 * those files only.
 */
export const THEME_HOSTS: Record<string, readonly string[]> = {
  'site/reference/assets/main.js': ['lunrjs.com', 'tartarus.org'],
  'site/reference/assets/style.css': ['developer.mozilla.org']
}

const RULES: { rule: string; pattern: RegExp }[] = [
  // A drive letter; `C:\…`, a placeholder that a comment writes for any path, names none.
  { rule: 'a drive letter', pattern: /(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\?|\/)(?![\\/…])/g },
  { rule: 'a home folder', pattern: /\/home\/|\/Users\//g },
  { rule: 'a local folder', pattern: /Developer/g },
  { rule: "an owner's checkout", pattern: /SHOP-GUESS/gi }
]

const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/([^/\s"'<>)\\?#:]+)/gi
const BARE_HOST =
  /(?<![\w.@/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|dev|cloud|eu|uk|de|fr|es|info|biz)(?![\w-])/gi

export type Finding = { line: number; rule: string }

/** A host the site may name, in any letter case. */
export function allowedHost(host: string, alsoAllowed: readonly string[] = []): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  return ALLOWED_HOSTS.some((pattern) => pattern.test(name)) || alsoAllowed.includes(name)
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

/**
 * What one text breaks, each by its line and rule. `secrets` are the values that must not appear
 * (a `dw.json`'s), compared in any letter case; `alsoAllowed`, hosts allowed in this text only.
 */
export function findLeaks(
  text: string,
  secrets: readonly string[] = [],
  alsoAllowed: readonly string[] = []
): Finding[] {
  const findings: Finding[] = []
  const add = (index: number, rule: string) => findings.push({ line: lineAt(text, index), rule })
  const scanned = text.replace(XML_NAMESPACE, (match) => ' '.repeat(match.length))
  for (const { rule, pattern } of RULES) {
    for (const match of scanned.matchAll(pattern)) add(match.index, rule)
  }
  for (const match of scanned.matchAll(URL_HOST)) {
    if (!allowedHost(match[1], alsoAllowed)) add(match.index, 'a host not allowed')
  }
  for (const match of scanned.matchAll(BARE_HOST)) {
    if (!allowedHost(match[0], alsoAllowed)) add(match.index, 'a host not allowed')
  }
  const lower = scanned.toLowerCase()
  for (const secret of secrets) {
    let at = lower.indexOf(secret.toLowerCase())
    while (at !== -1) {
      add(at, 'a dw.json value')
      at = lower.indexOf(secret.toLowerCase(), at + 1)
    }
  }
  return findings.sort((a, b) => a.line - b.line)
}

/** The data TypeDoc packs into a script (`window.searchData = "<base64 of deflate>"`), unpacked. */
export function packedData(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(/window\.\w+Data\s*=\s*"([A-Za-z0-9+/=]+)"/g)) {
    out.push(inflateSync(Buffer.from(match[1], 'base64')).toString('utf8'))
  }
  return out
}

/** Every string of a parsed JSON value of 6 characters or more: shorter ones are ordinary words. */
export function secretValues(value: unknown): string[] {
  if (typeof value === 'string') return value.trim().length >= 6 ? [value.trim()] : []
  if (Array.isArray(value)) return value.flatMap(secretValues)
  if (value && typeof value === 'object') return Object.values(value).flatMap(secretValues)
  return []
}

const TEXT_FILES = /\.(?:html|js|css|json|svg|txt|xml|md|map)$/i
const BINARY_FILES = /\.(?:png|jpe?g|gif|ico|webp|woff2?)$/i

function filesOf(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    return statSync(path).isDirectory() ? filesOf(path) : [path]
  })
}

function main(): void {
  const root = resolve(import.meta.dirname, '..')
  const site = join(root, 'site')
  if (!existsSync(site)) {
    console.error('check-site: no site/ to check: run npm run docs first')
    process.exit(1)
  }
  const dwJson = join(root, 'dw.json')
  const secrets = existsSync(dwJson) ? secretValues(JSON.parse(readFileSync(dwJson, 'utf8'))) : []
  const files = filesOf(site)
  const problems: string[] = []
  for (const file of files) {
    const name = relative(root, file).replace(/\\/g, '/')
    if (BINARY_FILES.test(file)) continue
    if (!TEXT_FILES.test(file)) {
      problems.push(`${name}: a file of a type the check does not read`)
      continue
    }
    const text = readFileSync(file, 'utf8')
    const allowed = THEME_HOSTS[name] ?? []
    for (const { line, rule } of findLeaks(text, secrets, allowed)) problems.push(`${name}:${line}: ${rule}`)
    for (const data of packedData(text)) {
      for (const { rule } of findLeaks(data, secrets)) problems.push(`${name} (packed data): ${rule}`)
    }
  }
  if (problems.length > 0) {
    for (const problem of [...new Set(problems)]) console.error(problem)
    console.error(`check-site: ${problems.length} problems in ${files.length} files`)
    process.exit(1)
  }
  console.log(`check-site: ${files.length} files, nothing found${secrets.length ? '' : ' (no dw.json to compare)'}`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main()
