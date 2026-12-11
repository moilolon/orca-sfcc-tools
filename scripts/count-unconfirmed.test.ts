// The counting script of phase 14 over the invented checkout: the fixtures written to a throwaway
// folder with every storefront's path naming a cartridge the checkout lacks, counted from the disk.
// Its output is digits and fixed words only, and it agrees with a pass over the same files in memory.
import { assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixtureEntries } from '../src/pieces/engine/checkout/testing'
import { checked, expectedScenarios, problemEntries } from '../src/pieces/engine/problems/testing'
import { countUnconfirmedNames, formatReport, UNCONFIRMED_CODES } from './count-unconfirmed'

/** Every line the script prints, in order: fixed words and a number (the counts of other problems, three). */
const LINES = [
  /^files analysed: \d+$/,
  /^storefronts: \d+$/,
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

test('the script prints only digits and fixed words, writes nothing, and counts as a pass in memory does', async () => {
  const changes = expectedScenarios().allIncomplete
  const folder = mkdtempSync(join(tmpdir(), 'count-unconfirmed-'))
  try {
    writeCheckout(folder, changes)
    const before = listAll(folder)
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(import.meta.dirname, 'resolve-ts.ts')).href, join(import.meta.dirname, 'count-unconfirmed.ts'), folder], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stderr, '')
    const lines = run.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n')
    assert.equal(lines.length, LINES.length, run.stdout)
    lines.forEach((line, i) => assert.match(line, LINES[i]))
    // No name of the checkout: none of its cartridges, sites, files or keys.
    for (const name of ['garden', 'Garden', 'app_', 'int_', 'cartridges', '/', '\\', '.', 'label', 'checks']) assert.ok(!run.stdout.includes(name), name)
    assert.deepEqual(listAll(folder), before)
    // The numbers are those of the same files checked in memory.
    const memory = await checked(changes)
    const report = await countUnconfirmedNames(folder)
    assert.equal(report.storefronts, 2)
    assert.equal(report.storefrontsWithMissingCartridge, 2)
    const perCode: Record<string, number> = Object.fromEntries(UNCONFIRMED_CODES.map((code) => [code, 0]))
    for (const [, list] of memory.problems.entries()) for (const each of list) if (each.severity === 'unconfirmed') perCode[each.code]++
    assert.deepEqual(report.perCode, perCode)
    for (const code of UNCONFIRMED_CODES) assert.ok(report.perCode[code] > 0, code)
    assert.equal(report.filesWithOne, memory.problems.unconfirmedFileCount())
    assert.deepEqual([report.errors, report.warnings, report.infos], [memory.problems.counts().error, memory.problems.counts().warning, memory.problems.counts().info])
    assert.ok(report.filesAnalysed > 0 && report.mostInOneFile > 0)
    assert.match(formatReport(report), /^files analysed: \d+\n/)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('the script refuses anything but one existing folder, naming none', () => {
  const script = join(import.meta.dirname, 'count-unconfirmed.ts')
  const missing = join(tmpdir(), 'count-unconfirmed-no-such-folder-x1')
  for (const args of [[], [missing], [missing, missing]]) {
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(import.meta.dirname, 'resolve-ts.ts')).href, script, ...args], { encoding: 'utf8' })
    assert.equal(run.status, 2)
    assert.equal(run.stdout, '')
    assert.ok(!run.stderr.includes('no-such-folder'), run.stderr)
  }
})
