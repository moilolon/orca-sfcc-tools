// The seen list: per environment, every signature met, with its counters and one bounded sample.
// New means not marked. Marking moves a signature to seen for good: more occurrences raise its
// count but never make it new again, unless a person forgets it, which drops it from the list.
// The lists of two environments are independent.
//
// Pure over the store it is given: no Orca or Node import. The worker gives it a store over
// `seen.json` in the plugin's data folder (data-folder.ts), whose `update` changes one role's list
// under the file's lock, so two workers (an old one still stopping, another copy of the plugin)
// never lose each other's changes. What is kept per signature is its counters and a sample
// (the normalised first line, the logger and the top frames), each cut to a bound: never a raw
// log entry. The caller masks the sample before it is recorded.

/**
 * The part of a store the list needs. With `update`, each change reads and writes the list in one
 * step its store makes atomic; without it, as `get` then `set`.
 */
export type SeenStore = {
  get<T extends SeenJson>(key: string, fallback: T): Promise<T>
  set(key: string, value: SeenJson): Promise<void>
  /** Replaces the value at `key` by `change(current)`, or leaves it when that answers undefined. */
  update?(key: string, change: (current: SeenJson | null) => SeenJson | undefined): Promise<void>
}

/** A JSON value, as a store keeps it. */
export type SeenJson = string | number | boolean | null | SeenJson[] | { [key: string]: SeenJson }

export type SampleFrame = { file: string; function: string | null; line: number | null }

/**
 * One occurrence's identity, as kept: bounded by `boundSample`. `pipeline` (the pipeline or
 * controller) and `level` are fields of the entry's first line the view shows as labelled rows; a
 * sample recorded before they were kept has neither. The site is never kept: it names the shop.
 */
export type Sample = { message: string; logger: string | null; frames: SampleFrame[]; pipeline?: string | null; level?: string | null }

export type SeenRecord = {
  /** Milliseconds since the epoch, of the oldest and the newest occurrence read. */
  firstSeen: number
  lastSeen: number
  count: number
  /** When a person marked it as seen; absent while it is new. */
  markedAt?: number
  /** The newest occurrence's sample. */
  sample: Sample
}

export type SeenRow = SeenRecord & { signature: string }

/** An occurrence to record: its signature, when it happened and its sample. */
export type Occurrence = { signature: string; at: number; sample: Sample }

/** The bounds of what is kept. */
export const LIMITS = {
  /** Signatures kept per environment; past it, the ones seen longest ago go first, seen ones before new ones. */
  signatures: 500,
  message: 300,
  logger: 120,
  /** The pipeline or controller of the entry. */
  field: 120,
  frames: 5,
  file: 240,
  function: 120
} as const

function cut(text: unknown, max: number): string {
  return typeof text === 'string' ? text.slice(0, max) : ''
}

/** A sample cut to `LIMITS`, holding only its own fields. */
export function boundSample(sample: Sample): Sample {
  const frames = Array.isArray(sample.frames) ? sample.frames.slice(0, LIMITS.frames) : []
  const field = (value: unknown) => (typeof value === 'string' && value ? cut(value, LIMITS.field) : null)
  return {
    message: cut(sample.message, LIMITS.message),
    logger: typeof sample.logger === 'string' ? cut(sample.logger, LIMITS.logger) : null,
    pipeline: field(sample.pipeline),
    level: typeof sample.level === 'string' && /^[A-Z]{1,10}$/.test(sample.level) ? sample.level : null,
    frames: frames.map((frame) => ({
      file: cut(frame.file, LIMITS.file),
      function: typeof frame.function === 'string' ? cut(frame.function, LIMITS.function) : null,
      line: typeof frame.line === 'number' && Number.isInteger(frame.line) && frame.line > 0 ? frame.line : null
    }))
  }
}

type Table = Record<string, SeenRecord>

/**
 * The key a list is stored under. A list is a role's, and the sandbox has one per sandbox: `sandbox`
 * for the plain keys of dw.json, `sandbox:<name>` for an entry of its `configs` (`sandboxListKey`
 * of src/core/b2c.ts).
 */
export function listKey(list: string): string {
  return `seen.${list}`
}

/** New first, then by the newest occurrence. */
function ordered(table: Table): SeenRow[] {
  return Object.entries(table)
    .map(([signature, record]) => ({ signature, ...record }))
    .sort((a, b) => Number(a.markedAt !== undefined) - Number(b.markedAt !== undefined) || b.lastSeen - a.lastSeen || a.signature.localeCompare(b.signature))
}

/** Drops the signatures past `LIMITS.signatures`: seen ones before new ones, the oldest first. */
function trim(table: Table): Table {
  const rows = Object.entries(table)
  if (rows.length <= LIMITS.signatures) return table
  rows.sort(([, a], [, b]) => Number(b.markedAt === undefined) - Number(a.markedAt === undefined) || b.lastSeen - a.lastSeen)
  return Object.fromEntries(rows.slice(0, LIMITS.signatures))
}

export type SeenList = {
  /** The role's signatures, new first, then by the newest occurrence. */
  list(role: string): Promise<SeenRow[]>
  /**
   * Records occurrences: one row per signature, its count raised by each occurrence. Answers the
   * signatures that were not in the list before.
   */
  record(role: string, occurrences: readonly Occurrence[]): Promise<{ added: string[] }>
  /** Marks signatures as seen at `at`; one already marked keeps its first mark. */
  mark(role: string, signatures: readonly string[], at: number): Promise<void>
  /** Drops a signature from the list: its next occurrence is new again. */
  forget(role: string, signature: string): Promise<void>
  /** How many of the role's signatures are new. */
  newCount(role: string): Promise<number>
}

export function createSeenList(store: SeenStore): SeenList {
  // Changes to one role's list run one after the other, so a mark during a read is not lost.
  const queues = new Map<string, Promise<unknown>>()
  function serial<T>(role: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(role) ?? Promise.resolve()
    const next = previous.then(work, work)
    queues.set(
      role,
      next.catch(() => undefined)
    )
    return next
  }
  const tableOf = (value: SeenJson | null | undefined): Table => (value && typeof value === 'object' && !Array.isArray(value) ? (value as unknown as Table) : {})
  const load = async (role: string): Promise<Table> => tableOf(await store.get<SeenJson>(listKey(role), {}))
  /** Changes a role's table: `change` edits it and answers false to write nothing. */
  async function change(role: string, edit: (table: Table) => boolean): Promise<void> {
    if (store.update) {
      await store.update(listKey(role), (current) => {
        const table = tableOf(current)
        return edit(table) ? (trim(table) as unknown as SeenJson) : undefined
      })
      return
    }
    const table = await load(role)
    if (edit(table)) await store.set(listKey(role), trim(table) as unknown as SeenJson)
  }

  return {
    list: (role) => serial(role, async () => ordered(await load(role))),
    record: (role, occurrences) =>
      serial(role, async () => {
        // A read that found nothing writes nothing: the list can be large.
        if (occurrences.length === 0) return { added: [] }
        let added: string[] = []
        await change(role, (table) => {
          added = []
          for (const { signature, at, sample } of occurrences) {
            const known = table[signature]
            if (!known) {
              table[signature] = { firstSeen: at, lastSeen: at, count: 1, sample: boundSample(sample) }
              added.push(signature)
              continue
            }
            known.count += 1
            known.firstSeen = Math.min(known.firstSeen, at)
            if (at >= known.lastSeen) {
              known.lastSeen = at
              known.sample = boundSample(sample)
            }
          }
          const kept = trim(table)
          added = added.filter((signature) => signature in kept)
          return true
        })
        return { added }
      }),
    mark: (role, signatures, at) =>
      serial(role, () =>
        change(role, (table) => {
          let changed = false
          for (const signature of signatures) {
            const known = table[signature]
            if (known && known.markedAt === undefined) {
              known.markedAt = at
              changed = true
            }
          }
          // Marking nothing writes nothing.
          return changed
        })
      ),
    forget: (role, signature) =>
      serial(role, () =>
        change(role, (table) => {
          if (!(signature in table)) return false
          delete table[signature]
          return true
        })
      ),
    newCount: (role) => serial(role, async () => Object.values(await load(role)).filter((record) => record.markedAt === undefined).length)
  }
}
