// What the problems' tests share: the invented checkout extended with `fixtures/problems/` (a file
// there replaces the checkout's of the same path), built with the committed `dw.*` index, and a
// pass over it.
import { readdirSync, readFileSync } from 'node:fs'
import { CheckoutIndex } from '../checkout/checkout'
import { MemoryFiles } from '../checkout/memory'
import { fixtureEntries } from '../checkout/testing'
import { committedDw, dwLookup } from '../query/testing'
import { CheckoutProblems } from './checkout'
import type { Problem } from './problem'

export const PROBLEMS_ROOT = new URL('../fixtures/problems/', import.meta.url)

export const BASE = 'cartridges/app_garden_base'
export const CORE = 'cartridges/app_garden_core'
export const OUTLET = 'cartridges/app_garden_outlet'

/** The files of `fixtures/problems/`, by relative path, with LF line breaks. */
export function problemEntries(): Record<string, string> {
  const entries: Record<string, string> = {}
  const walk = (url: URL, prefix: string) => {
    for (const entry of readdirSync(url, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, url), `${prefix}${entry.name}/`)
      else entries[`${prefix}${entry.name}`] = readFileSync(new URL(entry.name, url), 'utf8').replace(/\r\n?/g, '\n')
    }
  }
  walk(PROBLEMS_ROOT, '')
  return entries
}

/** The invented checkout with the problem fixtures over it; `changes` replace (or, null, remove) files. */
export function problemFiles(changes: Record<string, string | null> = {}): MemoryFiles {
  const entries: Record<string, string> = { ...fixtureEntries(), ...problemEntries() }
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) delete entries[path]
    else entries[path] = text
  }
  return new MemoryFiles(entries)
}

export type Checked = { index: CheckoutIndex; files: MemoryFiles; problems: CheckoutProblems }

/** The extended checkout, indexed, and one pass over it. */
export async function checked(changes: Record<string, string | null> = {}): Promise<Checked> {
  const files = problemFiles(changes)
  const index = new CheckoutIndex(files, { dw: dwLookup })
  await index.build()
  const problems = new CheckoutProblems(index, files, () => committedDw())
  await problems.run(null)
  return { index, files, problems }
}

/** A problem as a test compares it: its code, line and column, the text of its range, and its names. */
export function brief(text: string, problem: Problem): { code: string; line: number; column: number; at: string; args: Problem['args'] } {
  return { code: problem.code, line: problem.line, column: problem.column, at: text.slice(problem.start, problem.end), args: problem.args }
}

/** The original fixture site archive of the outlet, whose path names a cartridge the checkout does not hold. */
export function outletWithMissingCartridge(): string {
  const text = fixtureEntries()['sites/site_template/sites/GardenOutlet/site.xml']
  if (!text) throw new Error('no outlet site archive')
  return text
}

/** The shop's site archive with a cartridge the checkout does not hold added to its path. */
export function shopWithMissingCartridge(): string {
  const shop = fixtureEntries()['sites/site_template/sites/GardenShop/site.xml'] ?? ''
  const changed = shop.replace(/(<custom-cartridges>[^<]*)(<\/custom-cartridges>)/, '$1:int_garden_wishlist$2')
  if (changed === shop) throw new Error('no cartridge path in the shop site archive')
  return changed
}

/** A site archive with no cartridge path. */
function siteWithNoPath(site: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<site xmlns="http://www.demandware.com/xml/impex/site/2007-04-30" site-id="${site}">\n    <currency>EUR</currency>\n</site>\n`
}

const OUTLET_SITE = 'sites/site_template/sites/GardenOutlet/site.xml'
const SHOP_SITE = 'sites/site_template/sites/GardenShop/site.xml'

/**
 * The shapes of storefront paths the expected list holds: every path complete; the outlet's path
 * naming a cartridge the checkout lacks; every path so; and no path at all.
 */
export function expectedScenarios(): Record<string, Record<string, string | null>> {
  return {
    complete: {},
    outletIncomplete: { [OUTLET_SITE]: outletWithMissingCartridge() },
    allIncomplete: { [OUTLET_SITE]: outletWithMissingCartridge(), [SHOP_SITE]: shopWithMissingCartridge() },
    noPath: { [OUTLET_SITE]: siteWithNoPath('GardenOutlet'), [SHOP_SITE]: siteWithNoPath('GardenShop') }
  }
}

/** A problem as the expected list keeps it: everything but its offsets, which its line, column and text stand for. */
export type ListedProblem = { code: string; severity: string; line: number; column: number; at: string; args: Problem['args'] }

/** Every file with problems after one pass, in path order, each problem as the expected list keeps it. */
export async function problemList(check: Checked): Promise<Record<string, ListedProblem[]>> {
  const out: Record<string, ListedProblem[]> = {}
  for (const [path, problems] of check.problems.entries()) {
    const text = (await check.files.read(path)) ?? ''
    out[path] = problems.map((each) => ({ code: each.code, severity: each.severity, line: each.line, column: each.column, at: text.slice(each.start, each.end), args: each.args }))
  }
  return out
}

/** The committed expected list: what each scenario gave before phase 14. */
export const EXPECTED_PROBLEMS = new URL('../fixtures/problems-expected.json', import.meta.url)
