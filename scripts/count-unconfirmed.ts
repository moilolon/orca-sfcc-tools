// Counts the names a checkout's problems pass gives as not confirmed (phase 14), before anything
// of them is drawn, so the owner can judge the amount on a real checkout:
//
//   node --import ./scripts/resolve-ts.ts scripts/count-unconfirmed.ts <checkout folder>
//
// It builds the checkout index from the disk as the engine does, read-only, with no git ref read
// (only the site archives the folder holds give the storefront paths), runs one problems pass over
// it and prints numbers only: the files analysed, the storefronts and how many name a cartridge the
// checkout lacks, the count per code of a name that cannot be confirmed, how many files hold one,
// the most in one file, and how long the build and the pass took. No path, file name, cartridge,
// key, template or any other name of the checkout is printed, an error included, and nothing is
// written.
import { readFileSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { CheckoutIndex } from '../src/pieces/engine/checkout/checkout'
import { diskFiles } from '../src/pieces/engine/checkout/disk'
import { loadDwIndex, type DwIndex } from '../src/pieces/engine/dw/index'
import { MAX_UNCONFIRMED_PROBLEMS, problemFileKind } from '../src/pieces/engine/problems/analyse'
import { CheckoutProblems } from '../src/pieces/engine/problems/checkout'
import { PROBLEM_SEVERITY, type ProblemCode } from '../src/pieces/engine/problems/problem'

/** The codes of a name that cannot be confirmed, in the order they are printed. */
export const UNCONFIRMED_CODES = (Object.keys(PROBLEM_SEVERITY) as ProblemCode[]).filter((code) => PROBLEM_SEVERITY[code] === 'unconfirmed')

export type Report = {
  filesAnalysed: number
  storefronts: number
  storefrontsWithMissingCartridge: number
  perCode: Record<string, number>
  filesWithOne: number
  mostInOneFile: number
  /** Files whose unconfirmed problems reached the cap of their own: their counts are cut there. */
  filesAtCap: number
  /** The other problems of the pass, for comparison. */
  errors: number
  warnings: number
  infos: number
  buildMs: number
  passMs: number
}

/** The committed `dw.*` index, as the engine's worker loads it. */
function loadDw(): DwIndex | null {
  try {
    return loadDwIndex(JSON.parse(readFileSync(new URL('../data/dw-api.json', import.meta.url), 'utf8')) as unknown)
  } catch {
    return null
  }
}

/** Builds the index of the folder from the disk, runs one problems pass, and counts. */
export async function countUnconfirmedNames(root: string): Promise<Report> {
  const dw = loadDw()
  const files = diskFiles(root)
  const lookup = (module: string) => (dw ? (dw.findClass(module)?.id ?? (dw.packageClasses(module).length > 0 ? module.replace(/\//g, '.') : null)) : null)
  const index = new CheckoutIndex(files, { dw: lookup, git: null, metadataRef: '' })
  const buildStart = performance.now()
  await index.build()
  const buildMs = performance.now() - buildStart
  const problems = new CheckoutProblems(index, files, () => dw)
  const passStart = performance.now()
  await problems.run(null)
  const passMs = performance.now() - passStart
  const read = problems.lookup()
  let filesAnalysed = 0
  for (const path of index.filePaths()) if (problemFileKind(path, read.cartridgeOf(path)?.root ?? null)) filesAnalysed++
  const perCode: Record<string, number> = Object.fromEntries(UNCONFIRMED_CODES.map((code) => [code, 0]))
  let filesWithOne = 0
  let mostInOneFile = 0
  let filesAtCap = 0
  for (const [, list] of problems.entries()) {
    let inFile = 0
    for (const each of list) {
      if (each.severity !== 'unconfirmed') continue
      perCode[each.code]++
      inFile++
    }
    if (inFile > 0) filesWithOne++
    if (inFile >= MAX_UNCONFIRMED_PROBLEMS) filesAtCap++
    mostInOneFile = Math.max(mostInOneFile, inFile)
  }
  const unchecked = problems.uncheckedPaths()
  const counts = problems.counts()
  return {
    filesAnalysed,
    storefronts: unchecked.storefronts,
    storefrontsWithMissingCartridge: unchecked.affected,
    perCode,
    filesWithOne,
    mostInOneFile,
    filesAtCap,
    errors: counts.error,
    warnings: counts.warning,
    infos: counts.info,
    buildMs: Math.round(buildMs),
    passMs: Math.round(passMs)
  }
}

/** The report as lines of fixed words and numbers. */
export function formatReport(report: Report): string {
  const lines = [
    `files analysed: ${report.filesAnalysed}`,
    `storefronts: ${report.storefronts}`,
    `storefronts whose path names a missing cartridge: ${report.storefrontsWithMissingCartridge}`,
    ...UNCONFIRMED_CODES.map((code) => `${code}: ${report.perCode[code] ?? 0}`),
    `files with at least one: ${report.filesWithOne}`,
    `most in one file: ${report.mostInOneFile}`,
    `files at the cap of ${MAX_UNCONFIRMED_PROBLEMS}: ${report.filesAtCap}`,
    `other problems: ${report.errors} errors, ${report.warnings} warnings, ${report.infos} infos`,
    `index build ms: ${report.buildMs}`,
    `problems pass ms: ${report.passMs}`
  ]
  return `${lines.join('\n')}\n`
}

async function main(): Promise<void> {
  const root = process.argv[2]
  const isFolder = (() => {
    try {
      return root !== undefined && statSync(root).isDirectory()
    } catch {
      return false
    }
  })()
  if (process.argv.length !== 3 || !isFolder) {
    process.stderr.write('usage: count-unconfirmed <checkout folder> (one argument, an existing folder)\n')
    process.exitCode = 2
    return
  }
  try {
    process.stdout.write(formatReport(await countUnconfirmedNames(root)))
  } catch (error) {
    // Only the error's kind: its message or stack could name a file of the checkout.
    process.stderr.write(`count failed: ${error instanceof Error ? error.name : 'error'}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
