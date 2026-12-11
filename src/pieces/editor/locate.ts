// Which file an editor shows (spike S3). The frame knows the text and its workspace, never the
// path. Here, two sources, in order:
//   (a) a file the plugin itself opened in its editor (src/core/open-file.ts records it, with the
//       line to show) in the last `OPEN_WINDOW_MS`, when that file holds this text now: given to
//       the first editor that asks and then forgotten, so a copy opened later is never taken for it;
//   (b) the workspace's `.isml`, `.js`, `.xml` and `.properties` files whose text hashes the same:
//       an index of every one, built in the background and refreshed by file time. It answers only
//       once a walk of the whole workspace has ended: before that, a file read on its own (the
//       save's `refreshFile`) would make one path of several identical copies the answer. A walk
//       cut at `MAX_FILES` or `MAX_DEPTH`, or that could not list a folder, did not see everything
//       (`whole` false): it names no file as the only copy, and is walked again only once it is
//       `RETRY_PARTIAL_MS` old. Before a whole index answers, it looks again (`look()`): the time
//       of every folder it walked is read, and only a folder whose time changed (an entry added,
//       removed or renamed in it) is listed again, so a file copied after the walk (an override
//       made by copying a base cartridge's file) is offered with its original. A file overwritten
//       in place changes no folder's time: it is seen by the next walk, run on a miss.
// Several files with one text: the candidates, unless the person chose one for this workspace and
// text before. A save names a file only for the editor that saved it: the frame knows it was the
// one flushed before the save (locate-client.ts), so a save never names any other editor with
// the same text. Hashes are SHA-256 of the text as Orca decodes it (a BOM kept as U+FEFF, every
// line break as written), as UTF-8, in hex.
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { EDITOR_OPENS, isInside, type EditorOpen, type EditorOpens } from '../../core/open-file'
import type { Store } from '../../core/store'
import type { EditorLocated } from './protocol'

/** The file types indexed: those the editor opens. */
export const INDEXED = /\.(isml|js|xml|properties)$/i
/** Folders never walked. */
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['node_modules', 'bower_components'])
/** How deep the walk goes, and how many files it takes at most. */
export const MAX_DEPTH = 24
export const MAX_FILES = 60_000
/** Larger files are not hashed (no editor works on them by name). */
export const MAX_FILE_BYTES = 4 * 1024 * 1024
/** Candidates listed for identical files; the rest are counted. */
export const MAX_CANDIDATES = 20
/** Saves remembered per workspace, and choices kept per workspace. */
export const MAX_SAVES = 50
/** How long after the plugin opened a file the first editor holding its text is taken for it. */
export const OPEN_WINDOW_MS = 60_000
export const MAX_CHOICES = 200
/** An index younger than this answers a miss without being refreshed first. */
export const FRESH_MS = 2_000
/** How long an index whose walk did not see everything is answered from before it is walked again. */
export const RETRY_PARTIAL_MS = 60_000
/** Files of a folder read at once. */
const PARALLEL_READS = 16
/** Folder times read at once by a look. */
const PARALLEL_LOOKS = 32
/**
 * A folder whose time is not older than this when it was listed is not trusted: a file made in
 * the same tick as the listing (or within a coarse disk's step) changes no time the look could
 * see, so such a folder is listed again at every look until its time is older than its listing by
 * this much.
 */
export const RACY_MS = 2_000

/** Why a walk or a look did not see everything: logged by its code, once per workspace and cause. */
export type PartialCause = 'file_limit' | 'depth_limit' | 'list_failed' | 'time_failed'

/** How many files a walk takes and how deep it goes; tests make them small. */
export type IndexLimits = { files: number; depth: number }

/** A folder that is not there: not a failure, it holds nothing. */
function isGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The filesystem calls the index makes; tests pass a folder in memory. */
export type IndexFs = {
  /** The entries of a folder: names and whether each is a folder (links are neither). Throws `ENOENT` or `ENOTDIR` when it is gone. */
  list(dir: string): Promise<{ name: string; folder: boolean; file: boolean }[]>
  /** A folder's time, which changes when an entry is added to it, removed or renamed; null when it is gone. */
  folderTime(dir: string): Promise<number | null>
  /** A file's time and size; null when it is gone. */
  stat(file: string): Promise<{ mtimeMs: number; size: number } | null>
  read(file: string): Promise<string>
}

export const nodeFs: IndexFs = {
  async list(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map((entry) => ({ name: entry.name, folder: entry.isDirectory(), file: entry.isFile() }))
  },
  async folderTime(dir) {
    try {
      const info = await stat(dir)
      return info.isDirectory() ? info.mtimeMs : null
    } catch (error) {
      if (isGone(error)) return null
      throw error
    }
  },
  async stat(file) {
    try {
      const info = await stat(file)
      return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : null
    } catch {
      return null
    }
  },
  read: (file) => readFile(file, 'utf8')
}

/** `ticket`: the read that kept it, so a walk drops only what it could have seen. */
type Entry = { mtimeMs: number; size: number; hash: string | null; ticket: number }
/** What one read of a file found: gone (or too large), unchanged since its entry, or its hash now. */
type Read = { kind: 'gone' } | { kind: 'same'; hash: string } | { kind: 'read'; mtimeMs: number; size: number; hash: string | null }
/**
 * A folder walked: its time when it was listed, how deep it is (the root is 0), and whether its
 * time was too close to the moment of its listing to be trusted (`RACY_MS`).
 */
type Folder = { mtimeMs: number; depth: number; racy: boolean }
/** One listing of a folder: its subfolders and indexed files (relative paths), and whether a subfolder was too deep to walk. */
type Listing = { folders: { rel: string; depth: number }[]; files: string[]; cut: boolean }

/** The hashes of one workspace's files, by relative path (`/` between parts). */
export class FileIndex {
  readonly files = new Map<string, Entry>()
  private readonly byHash = new Map<string, Set<string>>()
  /** Every folder the walks listed, by relative path (`''` the root): what a look reads the time of. */
  private readonly folders = new Map<string, Folder>()
  builtAt = -Infinity
  /** Whether a walk has ended: until then the index knows only the files read on their own. */
  walked = false
  /**
   * Whether the last walk saw the whole workspace, and no look since failed to: false when it was
   * cut at the file or depth limit or a folder could not be listed or read. Then a hash found once
   * may have a copy no walk read.
   */
  whole = false
  /** Why the index is not whole: what the last walk, and every look since, could not see. */
  readonly partial = new Set<PartialCause>()
  /** Walks and looks run one after another, each after the last: this is the last. */
  private tail: Promise<void> = Promise.resolve()
  /** A walk queued or running, shared by every refresh until it ends. */
  private walking: Promise<void> | null = null
  /** A look queued that has not started: shared, since it reads every folder after each call that asked it. */
  private looking: Promise<void> | null = null
  /** The newest read of each file still running: an older read that ends after it keeps nothing. */
  private readonly reading = new Map<string, { ticket: number; run: Promise<string | null> }>()
  private tickets = 0
  /** Files hashed by the last refresh, and how long it took: what the background costs. */
  lastRefresh = { files: 0, hashed: 0, ms: 0 }

  readonly root: string
  private readonly fs: IndexFs
  private readonly api: typeof posix | typeof win32
  private readonly now: () => number
  private readonly limits: IndexLimits

  constructor(root: string, fs: IndexFs, api: typeof posix | typeof win32, now: () => number, limits: IndexLimits = { files: MAX_FILES, depth: MAX_DEPTH }) {
    this.root = root
    this.fs = fs
    this.api = api
    this.now = now
    this.limits = limits
  }

  /** Paths whose text hashes to `hash`, sorted. */
  lookup(hash: string): string[] {
    return [...(this.byHash.get(hash) ?? [])].sort()
  }

  private setHash(path: string, entry: Entry, hash: string | null): void {
    if (entry.hash) {
      const set = this.byHash.get(entry.hash)
      set?.delete(path)
      if (set && set.size === 0) this.byHash.delete(entry.hash)
    }
    entry.hash = hash
    if (hash) {
      let set = this.byHash.get(hash)
      if (!set) this.byHash.set(hash, (set = new Set()))
      set.add(path)
    }
  }

  /** Drops a file that is gone, unless a read that started after `firstTicket` (a save's) found it. */
  private drop(path: string, firstTicket: number): void {
    const entry = this.files.get(path)
    if (!entry || entry.ticket > firstTicket) return
    this.setHash(path, entry, null)
    this.files.delete(path)
  }

  /**
   * One file read again now (after a save, by the walk, or to check a recorded open). Reads of one
   * file may overlap (a save's and the walk's): only the one started last is kept, since it looked
   * at the disk last, and an older one that ends after it answers what it found.
   */
  refreshFile(path: string): Promise<string | null> {
    const ticket = ++this.tickets
    const run = this.readFile(path).then(
      (read) => {
        const newest = this.reading.get(path)
        if (newest?.ticket !== ticket) return newest ? newest.run : (this.files.get(path)?.hash ?? null)
        this.reading.delete(path)
        return this.keep(path, read, ticket)
      },
      (error: unknown) => {
        if (this.reading.get(path)?.ticket === ticket) this.reading.delete(path)
        throw error
      }
    )
    this.reading.set(path, { ticket, run })
    return run
  }

  private async readFile(path: string): Promise<Read> {
    const file = this.api.join(this.root, ...path.split('/'))
    const info = await this.fs.stat(file)
    if (!info || info.size > MAX_FILE_BYTES) return { kind: 'gone' }
    const old = this.files.get(path)
    if (old && old.mtimeMs === info.mtimeMs && old.size === info.size && old.hash) return { kind: 'same', hash: old.hash }
    let hash: string | null = null
    try {
      hash = hashText(await this.fs.read(file))
    } catch {
      hash = null
    }
    return { kind: 'read', mtimeMs: info.mtimeMs, size: info.size, hash }
  }

  private keep(path: string, read: Read, ticket: number): string | null {
    const old = this.files.get(path)
    if (read.kind === 'gone') {
      if (old) {
        this.setHash(path, old, null)
        this.files.delete(path)
      }
      return null
    }
    if (read.kind === 'same') {
      if (old) old.ticket = ticket
      return read.hash
    }
    const entry = old ?? { mtimeMs: read.mtimeMs, size: read.size, hash: null, ticket }
    entry.mtimeMs = read.mtimeMs
    entry.size = read.size
    entry.ticket = ticket
    this.files.set(path, entry)
    this.setHash(path, entry, read.hash)
    return read.hash
  }

  /** Reads files a few at a time (the disk works while the hashes are computed); how many got a new hash. */
  private async readAll(paths: string[]): Promise<number> {
    let hashed = 0
    for (let i = 0; i < paths.length; i += PARALLEL_READS) {
      const batch = paths.slice(i, i + PARALLEL_READS)
      const before = batch.map((path) => this.files.get(path)?.hash)
      const after = await Promise.all(batch.map((path) => this.refreshFile(path)))
      for (let k = 0; k < batch.length; k++) if (after[k] !== null && after[k] !== before[k]) hashed++
    }
    return hashed
  }

  /**
   * Lists one folder and records its time, read before the listing so a change made while it is
   * listed shows at the next look. `gone` when it is not there; `failed` when it could not be read.
   */
  private async list(rel: string, depth: number): Promise<Listing | 'gone' | 'failed'> {
    const dir = rel ? this.api.join(this.root, ...rel.split('/')) : this.root
    let time: number | null
    let entries: Awaited<ReturnType<IndexFs['list']>>
    // Taken before the time is read, so the listing is never thought later than it was.
    const listedAt = this.now()
    try {
      time = await this.fs.folderTime(dir)
      if (time === null) return 'gone'
      entries = await this.fs.list(dir)
    } catch (error) {
      return isGone(error) ? 'gone' : 'failed'
    }
    this.folders.set(rel, { mtimeMs: time, depth, racy: listedAt - time < RACY_MS })
    const listing: Listing = { folders: [], files: [], cut: false }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.folder) {
        if (SKIPPED_FOLDERS.has(entry.name)) continue
        if (depth < this.limits.depth) listing.folders.push({ rel: path, depth: depth + 1 })
        else listing.cut = true
      } else if (entry.file && INDEXED.test(entry.name)) listing.files.push(path)
    }
    return listing
  }

  /** Walks the workspace again: new files hashed, changed ones (by time or size) hashed again, gone ones dropped. One at a time. */
  refresh(): Promise<void> {
    if (!this.walking) {
      const done: Promise<void> = this.tail.then(() => this.walk()).finally(() => {
        if (this.walking === done) this.walking = null
      })
      this.walking = done
      this.tail = done.catch(() => {})
    }
    return this.walking
  }

  /**
   * Looks for what changed since the last walk or look, at the cost of one time per folder: a
   * folder whose time changed is listed again, its files read by time and its new folders walked
   * whole; a folder gone goes with its files. A look that has not started yet is shared: it starts
   * after every call that asked it, so it sees every change made before them.
   */
  look(): Promise<void> {
    if (!this.looking) {
      const done: Promise<void> = this.tail.then(() => {
        if (this.looking === done) this.looking = null
        return this.check()
      })
      this.looking = done
      this.tail = done.catch(() => {})
    }
    return this.looking
  }

  private async walk(): Promise<void> {
    const started = this.now()
    const firstTicket = this.tickets
    const seen = new Set<string>()
    const listed = new Set<string>()
    const causes = new Set<PartialCause>()
    let hashed = 0
    const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 0 }]
    while (queue.length > 0) {
      if (seen.size >= this.limits.files) {
        causes.add('file_limit')
        break
      }
      const { rel, depth } = queue.pop() as { rel: string; depth: number }
      const listing = await this.list(rel, depth)
      if (listing === 'gone') continue
      if (listing === 'failed') {
        causes.add('list_failed')
        continue
      }
      listed.add(rel)
      if (listing.cut) causes.add('depth_limit')
      queue.push(...listing.folders)
      const files: string[] = []
      for (const path of listing.files) {
        if (seen.size >= this.limits.files) {
          causes.add('file_limit')
          break
        }
        seen.add(path)
        files.push(path)
      }
      hashed += await this.readAll(files)
    }
    // A file the walk did not list is gone, unless a read that started after the walk did (a file
    // saved in a folder the walk had already listed) found it.
    for (const path of [...this.files.keys()]) if (!seen.has(path)) this.drop(path, firstTicket)
    for (const rel of [...this.folders.keys()]) if (!listed.has(rel)) this.folders.delete(rel)
    this.builtAt = this.now()
    this.walked = true
    this.whole = causes.size === 0
    this.partial.clear()
    for (const cause of causes) this.partial.add(cause)
    this.lastRefresh = { files: seen.size, hashed, ms: this.builtAt - started }
  }

  private async check(): Promise<void> {
    const firstTicket = this.tickets
    const known = [...this.folders]
    const changed: { rel: string; depth: number }[] = []
    const causes = new Set<PartialCause>()
    for (let i = 0; i < known.length; i += PARALLEL_LOOKS) {
      const batch = known.slice(i, i + PARALLEL_LOOKS)
      const times = await Promise.all(
        batch.map(([rel]) => this.fs.folderTime(rel ? this.api.join(this.root, ...rel.split('/')) : this.root).catch((): undefined => undefined))
      )
      for (let k = 0; k < batch.length; k++) {
        const [rel, folder] = batch[k]
        const time = times[k]
        if (time === undefined) causes.add('time_failed')
        else if (time === null) this.dropFolder(rel, firstTicket)
        // A time too close to its listing may hide a file made in the same tick: listed again.
        else if (time !== folder.mtimeMs || folder.racy) changed.push({ rel, depth: folder.depth })
      }
    }
    if (changed.length > 0) {
      // What each changed folder held before, read once: its subfolders and files.
      const subfolders = new Map<string, string[]>()
      const filesIn = new Map<string, string[]>()
      const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
      const add = (map: Map<string, string[]>, path: string) => {
        const parent = parentOf(path)
        const list = map.get(parent)
        if (list) list.push(path)
        else map.set(parent, [path])
      }
      for (const rel of this.folders.keys()) if (rel) add(subfolders, rel)
      for (const path of this.files.keys()) add(filesIn, path)
      const queue = changed
      while (queue.length > 0) {
        const { rel, depth } = queue.pop() as { rel: string; depth: number }
        const known = this.folders.has(rel)
        const listing = await this.list(rel, depth)
        if (listing === 'gone') {
          this.dropFolder(rel, firstTicket)
          continue
        }
        if (listing === 'failed') {
          causes.add('list_failed')
          continue
        }
        if (listing.cut) causes.add('depth_limit')
        const names = new Set(listing.folders.map((folder) => folder.rel))
        if (known) for (const sub of subfolders.get(rel) ?? []) if (!names.has(sub)) this.dropFolder(sub, firstTicket)
        // A folder new since the last pass is walked whole.
        for (const folder of listing.folders) if (!this.folders.has(folder.rel)) queue.push(folder)
        const listed = new Set(listing.files)
        if (known) for (const path of filesIn.get(rel) ?? []) if (!listed.has(path)) this.drop(path, firstTicket)
        const files: string[] = []
        for (const path of listing.files) {
          if (!this.files.has(path) && this.files.size + files.length >= this.limits.files) {
            causes.add('file_limit')
            continue
          }
          files.push(path)
        }
        await this.readAll(files)
      }
    }
    if (causes.size > 0) this.whole = false
    for (const cause of causes) this.partial.add(cause)
  }

  /** A folder gone: its record, its subfolders' and the files under it go. */
  private dropFolder(rel: string, firstTicket: number): void {
    if (!this.folders.has(rel)) return
    const under = (path: string) => rel === '' || path === rel || path.startsWith(`${rel}/`)
    for (const folder of [...this.folders.keys()]) if (under(folder)) this.folders.delete(folder)
    for (const path of [...this.files.keys()]) if (under(path)) this.drop(path, firstTicket)
  }

  get fresh(): boolean {
    return this.now() - this.builtAt < FRESH_MS
  }
}

export type LocatorDeps = {
  fs?: IndexFs
  platform?: string
  now?: () => number
  opens?: EditorOpens
  /** Where the choices among identical files are kept (the piece's store). */
  store?: Store
  /** The walk's limits, `MAX_FILES` and `MAX_DEPTH` unless given. */
  limits?: Partial<IndexLimits>
  /** The worker's log: why a workspace's files are not named, by code only, never a path or a name. */
  log?: (message: string) => void
}

const CHOICES_KEY = 'choices'

export class Locator {
  private readonly fs: IndexFs
  private readonly platform: string
  private readonly api: typeof posix | typeof win32
  private readonly now: () => number
  private readonly opens: EditorOpens
  private readonly store: Store | null
  private readonly limits: IndexLimits
  private readonly log: (message: string) => void
  /** The causes already logged per workspace (`<key>\n<cause>`): each is logged once. */
  private readonly logged = new Set<string>()
  private readonly indexes = new Map<string, FileIndex>()
  /** The files saved per workspace, newest last: only for the command that opens the last one. */
  private readonly saves = new Map<string, string[]>()

  constructor(deps: LocatorDeps = {}) {
    this.fs = deps.fs ?? nodeFs
    this.platform = deps.platform ?? process.platform
    this.api = this.platform === 'win32' ? win32 : posix
    this.now = deps.now ?? (() => Date.now())
    this.opens = deps.opens ?? EDITOR_OPENS
    this.store = deps.store ?? null
    this.limits = { files: MAX_FILES, depth: MAX_DEPTH, ...deps.limits }
    this.log = deps.log ?? (() => {})
  }

  private key(root: string): string {
    const resolved = this.api.resolve(root)
    return this.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  /** The index of a workspace's folder, made on first use (empty until its first refresh). */
  index(root: string): FileIndex {
    const key = this.key(root)
    let index = this.indexes.get(key)
    if (!index) {
      index = new FileIndex(this.api.resolve(root), this.fs, this.api, this.now, this.limits)
      this.indexes.set(key, index)
    }
    return index
  }

  /** Starts indexing a workspace without waiting: the first `locate` there finds it ready. */
  warm(root: string): void {
    void this.index(root).refresh()
  }

  /** The path of a file below `root`, relative and with `/`; null when it is not below it. */
  relative(root: string, file: string): string | null {
    const base = this.api.resolve(root)
    const full = this.api.resolve(base, file)
    if (!isInside(base, full, this.platform)) return null
    const rel = this.api.relative(base, full).split(this.api.sep).join('/')
    return rel === '' ? null : rel
  }

  /**
   * A save at `path` (relative to `root`): the relative path, or null outside the workspace. It
   * names no editor here (the editor that saved knows it was itself); it is kept for the command
   * and makes the index read the file again.
   */
  recordSave(root: string, path: string): string | null {
    const rel = this.relative(root, path)
    if (rel === null) return null
    const key = this.key(root)
    const list = (this.saves.get(key) ?? []).filter((saved) => saved !== rel)
    list.push(rel)
    if (list.length > MAX_SAVES) list.shift()
    this.saves.set(key, list)
    void this.index(root).refreshFile(rel).catch(() => {})
    return rel
  }

  /** The newest file saved in a workspace, relative; null when none was. */
  lastSaved(root: string, accept: (path: string) => boolean = () => true): string | null {
    const list = this.saves.get(this.key(root)) ?? []
    for (let i = list.length - 1; i >= 0; i--) if (accept(list[i])) return list[i]
    return null
  }

  /** Which file of the workspace at `root` holds the text with this hash. */
  async locate(root: string, workspaceId: string, hash: string): Promise<EditorLocated> {
    // (a) A file the plugin opened in its editor just now, newest first, when it holds this text.
    const index = this.index(root)
    for (const open of this.opens.under(this.api.resolve(root), this.platform)) {
      if (this.now() - open.at > OPEN_WINDOW_MS) continue
      const rel = this.relative(root, open.file)
      if (rel === null) continue
      if ((await index.refreshFile(rel)) !== hash) continue
      return this.taken(rel, open)
    }
    // (b) The workspace's files: walked whole once before any answer (a file a save read on its own
    // may have an identical copy the index has not seen yet), then walked by time on a miss unless
    // just walked. A walk that did not see everything is walked again only once it is
    // `RETRY_PARTIAL_MS` old, not on every call.
    const stale = index.whole ? !index.fresh && index.lookup(hash).length === 0 : this.now() - index.builtAt >= RETRY_PARTIAL_MS
    if (!index.walked || stale) await index.refresh()
    // A whole index looks for files copied, added or removed since its last pass before it answers.
    if (index.whole) await index.look()
    const found = index.lookup(hash)
    if (found.length === 0) return null
    // One copy found is the only one only when the whole workspace was seen.
    if (found.length === 1) {
      if (index.whole) return { path: found[0] }
      this.logPartial(root, index)
      return null
    }
    const chosen = await this.choice(workspaceId, hash)
    if (chosen && found.includes(chosen)) return { path: chosen }
    return { candidates: found.slice(0, MAX_CANDIDATES), more: Math.max(0, found.length - MAX_CANDIDATES) }
  }

  /**
   * A file not named because its workspace's index is not whole: said in the worker's log once per
   * workspace and cause, by its code alone, so the notice of a file not named can be traced.
   */
  private logPartial(root: string, index: FileIndex): void {
    const key = this.key(root)
    for (const cause of index.partial) {
      if (this.logged.has(`${key}\n${cause}`)) continue
      this.logged.add(`${key}\n${cause}`)
      this.log(`editor: a file is not named, its workspace was not read whole (${cause})`)
    }
  }

  /** A recorded open, given to the editor that asked and forgotten: never handed to a second one. */
  private taken(path: string, open: EditorOpen): EditorLocated {
    const answer: { path: string; line?: number; column?: number } = { path }
    if (open.line !== undefined) {
      answer.line = open.line
      if (open.column !== undefined) answer.column = open.column
    }
    this.opens.forget(open)
    return answer
  }

  /** The person's choice among identical files: kept only when that file holds this text. */
  async choose(root: string, workspaceId: string, hash: string, path: string): Promise<boolean> {
    const rel = this.relative(root, path)
    if (rel === null || (await this.index(root).refreshFile(rel)) !== hash) return false
    if (!this.store) return true
    const all = await this.store.get<Record<string, Record<string, string>>>(CHOICES_KEY, {})
    const mine = { ...(all[workspaceId] ?? {}) }
    delete mine[hash]
    mine[hash] = rel
    const keys = Object.keys(mine)
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CHOICES))) delete mine[old]
    await this.store.set(CHOICES_KEY, { ...all, [workspaceId]: mine })
    return true
  }

  private async choice(workspaceId: string, hash: string): Promise<string | null> {
    if (!this.store) return null
    const all = await this.store.get<Record<string, Record<string, string>>>(CHOICES_KEY, {})
    const path = all[workspaceId]?.[hash]
    return typeof path === 'string' ? path : null
  }
}
