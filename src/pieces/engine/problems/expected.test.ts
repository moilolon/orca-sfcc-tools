// The committed expected list (`fixtures/problems-expected.json`): the problems of
// `fixtures/problems/`, on each shape of storefront paths, as the engine gave them before phase 14.
// Every existing code keeps its meaning and its severity: a pass now gives the same list, the codes
// that phase added (`*_unconfirmed`) aside.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { checked, EXPECTED_PROBLEMS, expectedScenarios, problemList, type ListedProblem } from './testing'

/** The codes of names that cannot be confirmed, which the expected list predates. */
function isUnconfirmed(problem: ListedProblem): boolean {
  return problem.code.endsWith('_unconfirmed')
}

/** A list without the codes it predates, a file left with none dropped. */
function withoutUnconfirmed(list: Record<string, ListedProblem[]>): Record<string, ListedProblem[]> {
  const out: Record<string, ListedProblem[]> = {}
  for (const [path, problems] of Object.entries(list)) {
    const kept = problems.filter((each) => !isUnconfirmed(each))
    if (kept.length > 0) out[path] = kept
  }
  return out
}

test('the expected list holds every shape of storefront paths, each with problems', () => {
  const expected = JSON.parse(readFileSync(EXPECTED_PROBLEMS, 'utf8')) as Record<string, Record<string, ListedProblem[]>>
  assert.deepEqual(Object.keys(expected), Object.keys(expectedScenarios()))
  for (const [name, list] of Object.entries(expected)) assert.ok(Object.keys(list).length > 0, name)
})

test('every scenario gives the expected list, the codes of names that cannot be confirmed aside', async () => {
  const expected = JSON.parse(readFileSync(EXPECTED_PROBLEMS, 'utf8')) as Record<string, Record<string, ListedProblem[]>>
  for (const [name, changes] of Object.entries(expectedScenarios())) {
    const found = withoutUnconfirmed(await problemList(await checked(changes)))
    assert.deepEqual(found, expected[name], name)
  }
})
