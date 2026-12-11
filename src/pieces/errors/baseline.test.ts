// The baseline: every fixture entry that is not a service's keeps the signature and the sample the
// code gave it before phase 13, to the byte, through a read's own steps (parse, sign, sample). A
// change here makes a seen error read as new: fixtures/signatures.json changes only on purpose.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { BASELINE_ENTRIES } from './fixtures/baseline'
import { maskedSamples, occurrencesOf } from './digest'
import { ERROR_LEVELS, parseLogEntries } from './reader'

const EXPECTED = JSON.parse(readFileSync(new URL('./fixtures/signatures.json', import.meta.url), 'utf8')) as Record<string, { signature: string; sample: unknown }>

/** What a read makes of one entry: its signature and its sample, masked by a mask that changes nothing. */
async function readOne(entry: (typeof BASELINE_ENTRIES)[number][1]): Promise<{ signature: string; sample: unknown }> {
  const entries = parseLogEntries({ entries: [entry] }, { levels: ERROR_LEVELS })
  const { occurrences, newest } = occurrencesOf(entries)
  assert.equal(occurrences.length, 1)
  const samples = await maskedSamples(newest, async (text) => text)
  const [{ signature }] = occurrences
  return { signature, sample: samples.get(signature) }
}

test('every fixture entry keeps the signature and the sample of the baseline', async () => {
  const names = BASELINE_ENTRIES.map(([name]) => name)
  assert.equal(new Set(names).size, names.length, 'each name once')
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...names].sort(), 'the baseline names every fixture entry')
  for (const [name, entry] of BASELINE_ENTRIES) assert.deepEqual(await readOne(entry), EXPECTED[name], name)
})
