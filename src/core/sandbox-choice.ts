// Which sandbox the sandbox role reads, per configuration file, and the salt of the sandbox ids.
// Both live in core's storage. The choice is kept by the folder `b2c.configFolder()` names (the
// workspace, or its main checkout when only that one holds the file), so the worktrees that share
// a file share it; a name, or null for the plain keys of the file. Only src/core/b2c.ts reads it:
// it is the runner that hands b2c the entry chosen. The salt is created once per machine, so an id
// (`b2c.sandboxId`) tells one sandbox from another here without naming its host anywhere.
import { randomBytes } from 'node:crypto'
import type { JsonValue } from 'orca'
import type { Store } from './store'

/** The storage keys, in core's namespace. */
export const CHOICES_KEY = 'sandboxChoices'
export const SALT_KEY = 'sandboxSalt'

export type SandboxChoices = {
  /** The name chosen for the file kept for `folder` (a folder key of the runner); null: the plain keys. */
  get(folder: string): Promise<string | null>
  /** Sets it; null goes back to the plain keys. Answers whether it changed. */
  set(folder: string, name: string | null): Promise<boolean>
  /** The salt of this machine's sandbox ids: random, created on first use and kept. */
  salt(): Promise<string>
}

function choicesOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([, name]) => typeof name === 'string' && name !== '')) as Record<string, string>
}

/** A salt worth keeping: 32 random bytes as hexadecimal. */
const SALT = /^[0-9a-f]{64}$/

/**
 * Over core's storage. Changes are taken one at a time, so two choices made together never lose
 * one; the salt is read once and created at most once per worker.
 */
export function createSandboxChoices(store: Pick<Store, 'get' | 'set'>, random: () => string = () => randomBytes(32).toString('hex')): SandboxChoices {
  let writes: Promise<unknown> = Promise.resolve()
  let salt: Promise<string> | null = null
  return {
    async get(folder) {
      await writes.catch(() => undefined)
      return choicesOf(await store.get<JsonValue>(CHOICES_KEY, {}))[folder] ?? null
    },
    set(folder, name) {
      const step = writes.catch(() => undefined).then(async () => {
        const choices = choicesOf(await store.get<JsonValue>(CHOICES_KEY, {}))
        const before = choices[folder] ?? null
        const after = name || null
        if (before === after) return false
        if (after === null) delete choices[folder]
        else choices[folder] = after
        await store.set(CHOICES_KEY, choices)
        return true
      })
      writes = step
      return step
    },
    salt() {
      salt ??= (async () => {
        const kept = await store.get<JsonValue>(SALT_KEY, null)
        if (typeof kept === 'string' && SALT.test(kept)) return kept
        const made = random()
        await store.set(SALT_KEY, made)
        return made
      })().catch((error) => {
        // A storage that failed is asked again next time, never answered with a salt not kept.
        salt = null
        throw error
      })
      return salt
    }
  }
}

/** Kept in memory only: for a runner built without storage (tests, one-off tools). */
export function memoryChoices(): SandboxChoices {
  const data = new Map<string, JsonValue>()
  return createSandboxChoices({
    get: async <T extends JsonValue>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
    set: async (key, value) => void data.set(key, value)
  })
}
