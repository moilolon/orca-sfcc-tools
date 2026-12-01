// The `metadataRef` setting's default, `origin/data/metadata`: read only when it exists. While git
// cannot resolve it nothing is read or said, each check is one `rev-parse`, and it is read once it
// appears; a ref the person typed that does not exist keeps reporting `ref_not_found`.
import { assert, test } from 'orca/testing'
import { checkSetting, DEFAULT_SETTINGS, validRef } from '../../../core/settings'
import { CheckoutIndex, DEFAULT_METADATA_REF, GitError, type CheckoutOptions } from './checkout'
import type { CheckoutFiles } from './files'
import { validRef as coreValidRef } from '../../../core/git-ref'
import { validRef as gitValidRef } from './git'
import { FakeRef, fixtureFiles } from './testing'

async function built(files: CheckoutFiles, options: CheckoutOptions = {}): Promise<CheckoutIndex> {
  const index = new CheckoutIndex(files, options)
  await index.build()
  return index
}

/** The fixture checkout without its own site archives, so the paths can only come from the ref. */
function withoutArchives(): CheckoutFiles {
  const files = fixtureFiles()
  for (const path of [...files.paths()]) if (path.startsWith('sites/')) files.delete(path)
  return files
}

const COMMIT = 'c'.repeat(40)

test('the default metadata ref missing: nothing read, nothing said, one rev-parse a check, and read once it appears', async () => {
  assert.equal(DEFAULT_METADATA_REF, 'origin/data/metadata')
  const git = new FakeRef({}, {})
  const index = await built(withoutArchives(), { metadataRef: DEFAULT_METADATA_REF, git })
  assert.deepEqual(git.calls, [`commit ${DEFAULT_METADATA_REF}`], 'asked once, nothing listed or read')
  assert.equal(index.status().gitError, null, 'no failure said')
  assert.equal(index.status().pathSource, 'none')
  // Each check while it is missing: one rev-parse, and no new state published.
  const generation = index.generation
  for (let check = 0; check < 3; check++) await index.refreshRef()
  assert.deepEqual(git.calls.slice(1), Array(3).fill(`commit ${DEFAULT_METADATA_REF}`))
  assert.equal(index.generation, generation, 'nothing rebuilt')
  assert.equal(index.status().gitError, null)
  // A fetch brings it: the next check reads it.
  git.commits[DEFAULT_METADATA_REF] = COMMIT
  git.trees[COMMIT] = { 'sites/x/sites/GardenShop/site.xml': '<site site-id="GardenShop"><custom-cartridges>app_garden_base</custom-cartridges></site>' }
  await index.refreshRef()
  assert.deepEqual(index.storefronts().map((s) => [s.id, s.cartridges, s.source]), [['GardenShop', ['app_garden_base'], 'git-ref']])
  assert.equal(index.status().gitError, null)
  // A folder that is no git repository says nothing for the default either.
  const broken = new FakeRef({}, {}, new GitError('git_failed'))
  const quiet = await built(withoutArchives(), { metadataRef: DEFAULT_METADATA_REF, git: broken })
  assert.equal(quiet.status().gitError, null)
  await quiet.refreshRef()
  assert.equal(quiet.status().gitError, null)
  assert.deepEqual(broken.calls, [`commit ${DEFAULT_METADATA_REF}`, `commit ${DEFAULT_METADATA_REF}`])
})

test('a metadata ref the person typed that does not exist is reported as before', async () => {
  const git = new FakeRef({}, {})
  const index = await built(withoutArchives(), { metadataRef: 'origin/data/metadta', git })
  assert.equal(index.status().gitError, 'ref_not_found')
  await index.refreshRef()
  assert.equal(index.status().gitError, 'ref_not_found')
  const failing = await built(withoutArchives(), { metadataRef: 'origin/main', git: new FakeRef({}, {}, new GitError('git_failed')) })
  assert.equal(failing.status().gitError, 'git_failed')
})

test('the default of metadataRef the setup view offers is the one the code falls back to', () => {
  assert.equal(DEFAULT_SETTINGS.metadataRef, DEFAULT_METADATA_REF)
})

test('review fault 6: the setup view refuses a ref by git.ts’s own rule, not a copy of it', () => {
  // One function, core's (src/core/git-ref.ts): git.ts and the settings take it as it is.
  assert.equal(gitValidRef, coreValidRef)
  assert.equal(validRef, coreValidRef)
  for (const ref of ['origin/data/metadata', 'origin/main', '', '-x', 'a..b', 'a@{1}', 'a b', 'x'.repeat(201)]) assert.equal(checkSetting('metadataRef', ref).ok, gitValidRef(ref), ref)
})

test('review round 10: one failed check of the default ref keeps its last good paths and metadata, quietly, as a typed ref keeps its own', async () => {
  const tree = { 'sites/x/sites/GardenShop/site.xml': '<site site-id="GardenShop"><custom-cartridges>app_garden_base</custom-cartridges></site>' }
  const shown = (index: CheckoutIndex) => [index.storefronts().map((s) => [s.id, s.source]), index.status().gitError]
  for (const ref of [DEFAULT_METADATA_REF, 'origin/main']) {
    const git = new FakeRef({ [ref]: COMMIT }, { [COMMIT]: tree })
    const index = await built(withoutArchives(), { metadataRef: ref, git })
    assert.deepEqual(shown(index), [[['GardenShop', 'git-ref']], null], `${ref} read`)
    // One periodic check finds git failing (busy, a timeout): the last good data of that ref stays.
    git.failure = new GitError('git_failed')
    await index.refreshRef()
    const said = ref === DEFAULT_METADATA_REF ? null : 'git_failed'
    assert.deepEqual(shown(index), [[['GardenShop', 'git-ref']], said], `${ref} after a failed check`)
    // Git answers again: as before.
    git.failure = null
    git.commits[ref] = 'd'.repeat(40)
    git.trees['d'.repeat(40)] = tree
    await index.refreshRef()
    assert.deepEqual(shown(index), [[['GardenShop', 'git-ref']], null], `${ref} read again`)
  }
  // The default gone for real (git answers it names nothing): dropped, quietly.
  const git = new FakeRef({ [DEFAULT_METADATA_REF]: COMMIT }, { [COMMIT]: tree })
  const index = await built(withoutArchives(), { metadataRef: DEFAULT_METADATA_REF, git })
  git.commits = {}
  await index.refreshRef()
  assert.deepEqual(shown(index), [[], null])
})
