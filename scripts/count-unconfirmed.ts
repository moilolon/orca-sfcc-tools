// Counts the names a checkout's problems pass gives as not confirmed (phase 14), before anything
// of them is drawn, so the owner can judge the amount on a real checkout:
//
//   node --import ./scripts/resolve-ts.ts scripts/count-unconfirmed.ts <checkout folder> [<ref> | --no-ref]
//
// It builds the checkout index from the disk as the engine does, read-only, and reads the metadata
// ref as the worker does with the default settings: `DEFAULT_METADATA_REF`, or the ref named as the
// second argument (checked by `validRef`), or none with `--no-ref`. The ref is read through the
// engine's own reader (`checkout/git.ts`: `rev-parse`, `ls-tree` and `show` only, nothing written),
// stopped at the end. Then one problems pass, and numbers only: the files analysed, the
// storefronts, how many take their path from the checkout and how many from the ref, and how many
// name a cartridge the checkout lacks, whether the ref was read, the count per code of a name that
// cannot be confirmed, how many files hold one, the most in one file, and how long the build and
// the pass took. No path, file name, cartridge, key, template, ref or any other name is printed,
// an error included, and nothing is written.
import { readFileSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { validRef } from '../src/core/git-ref'
import { CheckoutIndex, DEFAULT_METADATA_REF, GitError, type GitFailure, type RefReader } from '../src/pieces/engine/checkout/checkout'
import { diskFiles } from '../src/pieces/engine/checkout/disk'
import { createGitReader, type StoppableRefReader } from '../src/pieces/engine/checkout/git'
import { loadDwIndex, type DwIndex } from '../src/pieces/engine/dw/index'
import { MAX_UNCONFIRMED_PROBLEMS, problemFileKind } from '../src/pieces/engine/problems/analyse'
import { CheckoutProblems } from '../src/pieces/engine/problems/checkout'
import { PROBLEM_SEVERITY, type ProblemCode } from '../src/pieces/engine/problems/problem'

/** The codes of a name that cannot be confirmed, in the order they are printed. */
export const UNCONFIRMED_CODES = (Object.keys(PROBLEM_SEVERITY) as ProblemCode[]).filter((code) => PROBLEM_SEVERITY[code] === 'unconfirmed')

/** What became of the metadata ref: read, naming no commit, failed with a code of git's reader, or not asked for. */
export type RefOutcome = { state: 'read' } | { state: 'absent' } | { state: 'failed'; code: GitFailure } | { state: 'not asked' }

export type Report = {
  filesAnalysed: number
  storefronts: number
  storefrontsFromCheckout: number
  storefrontsFromRef: number
  storefrontsWithMissingCartridge: number
  ref: RefOutcome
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

/** A reader that records what came of the ref: the index says nothing of a default it could not read. */
function watched(reader: RefReader): { reader: RefReader; outcome: () => RefOutcome } {
  let outcome: RefOutcome = { state: 'not asked' }
  const failed = (error: unknown): never => {
    outcome = { state: 'failed', code: error instanceof GitError ? error.code : 'git_failed' }
    throw error
  }
  return {
    reader: {
      async commit(ref) {
        const commit = await reader.commit(ref).catch(failed)
        outcome = commit === null ? { state: 'absent' } : { state: 'read' }
        return commit
      },
      list: (ref, path) => reader.list(ref, path).catch(failed),
      read: (ref, path) => reader.read(ref, path).catch(failed)
    },
    outcome: () => outcome
  }
}

export type CountOptions = {
  /** The metadata ref to read; null reads none. `DEFAULT_METADATA_REF` when left out. */
  ref?: string | null
  /** Makes the ref's reader; the engine's own, over the folder, when left out. */
  git?: (root: string) => StoppableRefReader
}

/** Builds the index of the folder from the disk (and the ref), runs one problems pass, and counts. */
export async function countUnconfirmedNames(root: string, options: CountOptions = {}): Promise<Report> {
  const ref = options.ref === undefined ? DEFAULT_METADATA_REF : options.ref
  if (ref !== null && !validRef(ref)) throw new GitError('ref_invalid')
  const dw = loadDw()
  const files = diskFiles(root)
  const lookup = (module: string) => (dw ? (dw.findClass(module)?.id ?? (dw.packageClasses(module).length > 0 ? module.replace(/\//g, '.') : null)) : null)
  const git = ref === null ? null : (options.git ?? ((folder: string) => createGitReader(folder)))(root)
  const seen = git ? watched(git) : null
  try {
    const index = new CheckoutIndex(files, { dw: lookup, git: seen?.reader ?? null, metadataRef: ref ?? '' })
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
    const storefronts = index.storefronts()
    const unchecked = problems.uncheckedPaths()
    const counts = problems.counts()
    return {
      filesAnalysed,
      storefronts: unchecked.storefronts,
      storefrontsFromCheckout: storefronts.filter((each) => each.source === 'site-archive').length,
      storefrontsFromRef: storefronts.filter((each) => each.source === 'git-ref').length,
      storefrontsWithMissingCartridge: unchecked.affected,
      ref: seen ? seen.outcome() : { state: 'not asked' },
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
  } finally {
    await git?.stop()
  }
}

/** The report as lines of fixed words and numbers. */
export function formatReport(report: Report): string {
  const lines = [
    `files analysed: ${report.filesAnalysed}`,
    `metadata ref: ${report.ref.state === 'failed' ? `failed ${report.ref.code}` : report.ref.state}`,
    `storefronts: ${report.storefronts}`,
    `storefronts with their path from the checkout: ${report.storefrontsFromCheckout}`,
    `storefronts with their path from the ref: ${report.storefrontsFromRef}`,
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

const USAGE = 'usage: count-unconfirmed <checkout folder> [<ref> | --no-ref] (an existing folder; a ref git accepts)\n'

async function main(): Promise<void> {
  const [root, second, ...rest] = process.argv.slice(2)
  const isFolder = (() => {
    try {
      return root !== undefined && statSync(root).isDirectory()
    } catch {
      return false
    }
  })()
  const ref = second === undefined ? DEFAULT_METADATA_REF : second === '--no-ref' ? null : second
  if (!isFolder || rest.length > 0 || (ref !== null && !validRef(ref))) {
    process.stderr.write(USAGE)
    process.exitCode = 2
    return
  }
  try {
    process.stdout.write(formatReport(await countUnconfirmedNames(root, { ref })))
  } catch (error) {
    // Only the error's kind: its message or stack could name a file of the checkout.
    process.stderr.write(`count failed: ${error instanceof Error ? error.name : 'error'}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
