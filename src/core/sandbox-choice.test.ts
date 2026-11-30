// The sandbox chosen per file and the salt of the sandbox ids, over storage in memory.
import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import { CHOICES_KEY, createSandboxChoices, SALT_KEY } from './sandbox-choice'

function memory(initial: Record<string, JsonValue> = {}) {
  const data = new Map<string, JsonValue>(Object.entries(initial))
  let writes = 0
  return {
    data,
    get writes() {
      return writes
    },
    store: {
      get: async <T extends JsonValue>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
      set: async (key: string, value: JsonValue) => {
        writes++
        data.set(key, value)
      }
    }
  }
}

test('a choice is kept per folder; null, or the same name again, is the plain keys or nothing new', async () => {
  const storage = memory()
  const choices = createSandboxChoices(storage.store)
  assert.equal(await choices.get('/work/shop'), null)
  assert.equal(await choices.set('/work/shop', 'alpha'), true)
  assert.equal(await choices.set('/work/shop', 'alpha'), false)
  assert.equal(await choices.set('/work/other', 'beta'), true)
  assert.deepEqual([await choices.get('/work/shop'), await choices.get('/work/other')], ['alpha', 'beta'])
  assert.equal(await choices.set('/work/shop', null), true)
  assert.equal(await choices.set('/work/shop', ''), false, 'empty is the plain keys too')
  assert.deepEqual(storage.data.get(CHOICES_KEY), { '/work/other': 'beta' })
})

test('choices made together are all kept, and a stored value of the wrong shape is ignored', async () => {
  const storage = memory({ [CHOICES_KEY]: { '/a': 42, '/b': 'kept' } as unknown as JsonValue })
  const choices = createSandboxChoices(storage.store)
  await Promise.all(['/c', '/d', '/e'].map((folder, i) => choices.set(folder, `name-${i}`)))
  assert.deepEqual(storage.data.get(CHOICES_KEY), { '/b': 'kept', '/c': 'name-0', '/d': 'name-1', '/e': 'name-2' })
  assert.equal(await choices.get('/a'), null)
})

test('the salt is made once, kept, and read back by the next worker; a malformed one is replaced', async () => {
  const storage = memory()
  let made = 0
  const random = () => `${String(++made).padStart(2, '0')}`.repeat(32)
  const first = createSandboxChoices(storage.store, random)
  const [a, b] = await Promise.all([first.salt(), first.salt()])
  assert.equal(a, b)
  assert.equal(made, 1, 'made once, even when asked twice at once')
  assert.equal(storage.data.get(SALT_KEY), a)
  assert.equal(await createSandboxChoices(storage.store, random).salt(), a, 'the next worker reads it')
  storage.data.set(SALT_KEY, 'short')
  const fresh = await createSandboxChoices(storage.store, random).salt()
  assert.match(fresh, /^[0-9a-f]{64}$/)
  assert.notEqual(fresh, a)
  // The default salt is 32 random bytes.
  assert.match(await createSandboxChoices(memory().store).salt(), /^[0-9a-f]{64}$/)
})
