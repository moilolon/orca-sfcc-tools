// The counting script of phase 14 over the invented checkout: the fixtures written to a throwaway
// folder with every storefront's path naming a cartridge the checkout lacks, counted from the disk,
// with no ref and with a ref that names no commit. Its output is digits and fixed words only, and it
// agrees with a pass over the same files in memory. A stand-in reader shows a ref read, one that
// fails, and that the reader is stopped.
import { assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { GitError } from '../src/pieces/engine/checkout/checkout'
import type { StoppableRefReader } from '../src/pieces/engine/checkout/git'
import { fixtureEntries } from '../src/pieces/engine/checkout/testing'
import { checked, expectedScenarios, problemEntries } from '../src/pieces/engine/problems/testing'
import { countUnconfirmedNames, formatReport, UNCONFIRMED_CODES } from './count-unconfirmed'

/** Every line the script prints, in order: fixed words and a number (the counts of other problems, three). */
const LINES = [
  /^files analysed: \d+$/,
  /^metadata ref: (read|absent|not asked|failed [a-z_]+)$/,
  /^storefronts: \d+$/,
  /^storefronts with their path from the checkout: \d+$/,
  /^storefronts with their path from the ref: \d+$/,
  /^storefronts whose path names a missing cartridge: \d+$/,
  /^template_unconfirmed: \d+$/,
  /^resource_unconfirmed: \d+$/,
  /^bundle_unconfirmed: \d+$/,
  /^form_include_unconfirmed: \d+$/,
  /^files with at least one: \d+$/,
  /^most in one file: \d+$/,
  /^files at the cap of \d+: \d+$/,
  /^other problems: \d+ errors, \d+ warnings, \d+ infos$/,
  /^index build ms: \d+$/,
  /^problems pass ms: \d+$/
]

/** A ref named by the caller that no repository has: never in the output. */
const NO_SUCH_REF = 'refs/heads/no-such-ref-x9'

const OUTLET_SITE = 'sites/site_template/sites/GardenOutlet/site.xml'
const SHOP_SITE = 'sites/site_template/sites/GardenShop/site.xml'

function writeCheckout(folder: string, changes: Record<string, string | null>): void {
  const entries: Record<string, string | null> = { ...fixtureEntries(), ...problemEntries(), ...changes }
  for (const [path, text] of Object.entries(entries)) {
    if (text === null) continue
    mkdirSync(join(folder, path, '..'), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}

function listAll(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
}

function runScript(args: string[]) {
  return spawnSync(process.execPath, ['--import', pathToFileURL(join(import.meta.dirname, 'resolve-ts.ts')).href, join(import.meta.dirname, 'count-unconfirmed.ts'), ...args], { encoding: 'utf8' })
}

/** The lines of a run that ended well, each held to its pattern; no name of the checkout or of the ref. */
function heldLines(run: ReturnType<typeof runScript>): string[] {
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stderr, '')
  const lines = run.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n')
  assert.equal(lines.length, LINES.length, run.stdout)
  lines.forEach((line, i) => assert.match(line, LINES[i]))
  for (const name of ['garden', 'Garden', 'app_', 'int_', 'cartridges', '/', '\\', '.', 'label', 'checks', 'no-such', 'origin']) assert.ok(!run.stdout.includes(name), name)
  return lines
}

test('the script prints only digits and fixed words, with no ref and with a ref that names no commit, writes nothing, and counts as a pass in memory does', async () => {
  const changes = expectedScenarios().allIncomplete
  const folder = mkdtempSync(join(tmpdir(), 'count-unconfirmed-'))
  try {
    writeCheckout(folder, changes)
    // A repository with no commit: every ref names none.
    const init = spawnSync('git', ['init', '-q'], { cwd: folder, encoding: 'utf8' })
    assert.equal(init.status, 0, init.stderr)
    const before = listAll(folder)
    const none = heldLines(runScript([folder, '--no-ref']))
    assert.equal(none[1], 'metadata ref: not asked')
    const absent = heldLines(runScript([folder, NO_SUCH_REF]))
    assert.equal(absent[1], 'metadata ref: absent')
    const byDefault = heldLines(runScript([folder]))
    assert.equal(byDefault[1], 'metadata ref: absent')
    for (const lines of [none, absent, byDefault]) {
      assert.equal(lines[3], 'storefronts with their path from the checkout: 2')
      assert.equal(lines[4], 'storefronts with their path from the ref: 0')
    }
    assert.deepEqual(listAll(folder), before)
    // The numbers are those of the same files checked in memory.
    const memory = await checked(changes)
    const report = await countUnconfirmedNames(folder, { ref: null })
    assert.equal(report.storefronts, 2)
    assert.equal(report.storefrontsWithMissingCartridge, 2)
    const perCode: Record<string, number> = Object.fromEntries(UNCONFIRMED_CODES.map((code) => [code, 0]))
    for (const [, list] of memory.problems.entries()) for (const each of list) if (each.severity === 'unconfirmed') perCode[each.code]++
    assert.deepEqual(report.perCode, perCode)
    for (const code of UNCONFIRMED_CODES) assert.ok(report.perCode[code] > 0, code)
    assert.equal(report.filesWithOne, memory.problems.unconfirmedFileCount())
    assert.deepEqual([report.errors, report.warnings, report.infos], [memory.problems.counts().error, memory.problems.counts().warning, memory.problems.counts().info])
    assert.ok(report.filesAnalysed > 0 && report.mostInOneFile > 0)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** A stand-in for the engine's reader: the ref holds the files given, or every call fails with `fails`. */
function fakeReader(files: Record<string, string>, fails: GitError | null = null): StoppableRefReader & { calls: string[]; stopped: number } {
  const reader = {
    calls: [] as string[],
    stopped: 0,
    async commit(ref: string) {
      reader.calls.push(`commit ${ref}`)
      if (fails) throw fails
      return 'c0ffee'
    },
    async list(commit: string) {
      reader.calls.push(`list ${commit}`)
      return Object.keys(files)
    },
    async read(commit: string, path: string) {
      reader.calls.push(`read ${commit}`)
      return files[path] ?? null
    },
    async stop() {
      reader.stopped++
    }
  }
  return reader
}

test('the paths taken from the ref are counted as such, a failed read is said by its code, and the reader is stopped', async () => {
  const entries = { ...fixtureEntries(), ...problemEntries(), ...expectedScenarios().allIncomplete }
  const sites = { [OUTLET_SITE]: entries[OUTLET_SITE] as string, [SHOP_SITE]: entries[SHOP_SITE] as string }
  const folder = mkdtempSync(join(tmpdir(), 'count-unconfirmed-ref-'))
  try {
    // The checkout without its site archives: the ref holds them.
    writeCheckout(folder, { ...expectedScenarios().allIncomplete, [OUTLET_SITE]: null, [SHOP_SITE]: null })
    const reader = fakeReader(sites)
    const fromRef = await countUnconfirmedNames(folder, { git: () => reader })
    assert.deepEqual(fromRef.ref, { state: 'read' })
    assert.equal(fromRef.storefronts, 2)
    assert.equal(fromRef.storefrontsFromRef, 2)
    assert.equal(fromRef.storefrontsFromCheckout, 0)
    assert.equal(reader.calls[0], 'commit origin/data/metadata')
    assert.equal(reader.stopped, 1)
    // The same names as when the checkout holds the archives.
    const inCheckout = await checked(expectedScenarios().allIncomplete)
    let total = 0
    for (const [, list] of inCheckout.problems.entries()) for (const each of list) if (each.severity === 'unconfirmed') total++
    assert.equal(Object.values(fromRef.perCode).reduce((a, b) => a + b, 0), total)
    const failing = fakeReader(sites, new GitError('git_timeout'))
    const failed = await countUnconfirmedNames(folder, { ref: 'refs/heads/metadata', git: () => failing })
    assert.deepEqual(failed.ref, { state: 'failed', code: 'git_timeout' })
    assert.equal(failed.storefronts, 0)
    assert.equal(failing.stopped, 1)
    assert.match(formatReport(failed), /\nmetadata ref: failed git_timeout\n/)
    const unused = fakeReader(sites)
    const noRef = await countUnconfirmedNames(folder, { ref: null, git: () => unused })
    assert.deepEqual(noRef.ref, { state: 'not asked' })
    assert.deepEqual(unused.calls, [])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('the script refuses anything but one existing folder and a ref git accepts, naming neither', () => {
  const missing = join(tmpdir(), 'count-unconfirmed-no-such-folder-x1')
  const folder = mkdtempSync(join(tmpdir(), 'count-unconfirmed-args-'))
  try {
    for (const args of [[], [missing], [missing, '--no-ref'], [folder, '--no-ref', 'extra'], [folder, 'bad..ref-x7'], [folder, '-rf-x7']]) {
      const run = runScript(args)
      assert.equal(run.status, 2)
      assert.equal(run.stdout, '')
      for (const name of ['no-such-folder', 'x7']) assert.ok(!run.stderr.includes(name), run.stderr)
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
