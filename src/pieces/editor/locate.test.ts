// The index that names an editor's file, over a workspace in memory whose listings and reads a
// test can hold: identical copies are offered whatever order a save, its read of the file and a
// locate come in, and a read or a walk that ends late never undoes a newer one. No timer: each
// order is made by holding a call until the test lets it go.
import { assert, test } from 'orca/testing'
import { EditorOpens } from '../../core/open-file'
import { FRESH_MS, hashText, Locator, RACY_MS, RETRY_PARTIAL_MS, type IndexFs, type IndexLimits } from './locate'

const ROOT = '/ws'
const TILE = '<isinclude template="product/components/price"/>\n<div class="tile">${product.name}</div>\n'
const HOME = '<isdecorate template="common/layout/page">\n    <isslot id="home-main" context="global"/>\n</isdecorate>\n'
const ONE = 'cartridges/app_one/cartridge/templates/default/product/tile.isml'
const TWO = 'cartridges/app_two/cartridge/templates/default/product/tile.isml'
const BOTH = [ONE, TWO]
const HOME_ONE = 'cartridges/app_one/cartridge/templates/default/home.isml'
const HOME_TWO = 'cartridges/app_two/cartridge/templates/default/home.isml'
const HOME_THREE = 'cartridges/app_three/cartridge/templates/default/home.isml'
const ONE_FOLDER = `${ROOT}/cartridges/app_one`
const TWO_FOLDER = `${ROOT}/cartridges/app_two/cartridge/templates/default/product`

/** A call held until the test lets it go; `reached` settles once the call is made. */
type Hold = { reached: Promise<void>; release(): void }

function hold(): Hold & { arrive(): void; wait: Promise<void> } {
  let arrive = () => {}
  let release = () => {}
  const reached = new Promise<void>((resolve) => (arrive = resolve))
  const wait = new Promise<void>((resolve) => (release = resolve))
  return { reached, wait, arrive, release }
}

/** A workspace in memory, by absolute path. A held read returns the text the file had when it was asked. */
class MemoryFs implements IndexFs {
  readonly files = new Map<string, { text: string; mtimeMs: number }>()
  /** Each folder's time, changed as a disk changes it: when an entry is added to it or removed from it. */
  private readonly times = new Map<string, number>([[ROOT, 0]])
  lists = 0
  /** Folder times read: what a look costs. */
  looks = 0
  private readonly heldLists = new Map<string, ReturnType<typeof hold>>()
  private readonly heldTimes = new Map<string, ReturnType<typeof hold>>()
  private readonly heldReads = new Map<string, ReturnType<typeof hold>>()
  private readonly failing = new Set<string>()
  private clock = 1

  private exists(dir: string): boolean {
    if (dir === ROOT) return true
    for (const file of this.files.keys()) if (file.startsWith(`${dir}/`)) return true
    return false
  }

  /** The folders from the root down to the one holding `file`. */
  private folders(file: string): string[] {
    const parts = file.slice(ROOT.length + 1).split('/').slice(0, -1)
    return [ROOT, ...parts.map((_, i) => `${ROOT}/${parts.slice(0, i + 1).join('/')}`)]
  }

  /** `sameTick`: made in the same tick as the folder's time, which so does not move. */
  write(path: string, text: string, options: { sameTick?: boolean } = {}): void {
    const file = `${ROOT}/${path}`
    const created = !this.files.has(file)
    const before = this.folders(file).map((dir) => this.exists(dir))
    this.files.set(file, { text, mtimeMs: this.clock++ })
    if (!created || options.sameTick) return
    // The file's folder changes; so does the parent of each folder the write created.
    const folders = this.folders(file)
    const stamp = this.clock++
    this.times.set(folders[folders.length - 1], stamp)
    for (let i = 1; i < folders.length; i++) if (!before[i]) this.times.set(folders[i - 1], stamp)
  }

  remove(path: string): void {
    const file = `${ROOT}/${path}`
    if (!this.files.delete(file)) return
    const folders = this.folders(file)
    const stamp = this.clock++
    this.times.set(folders[folders.length - 1], stamp)
    for (let i = 1; i < folders.length; i++) if (!this.exists(folders[i])) this.times.set(folders[i - 1], stamp)
  }

  /** Sets a folder's time, as the disk's clock gave it. */
  setTime(dir: string, time: number): void {
    this.times.set(dir, time)
  }

  /** The next listing of `dir` waits for `release()`. */
  holdList(dir: string): Hold {
    const held = hold()
    this.heldLists.set(dir, held)
    return held
  }

  /** The next read of the time of `dir` waits for `release()`, and gives the time it had when asked. */
  holdTime(dir: string): Hold {
    const held = hold()
    this.heldTimes.set(dir, held)
    return held
  }

  /** The next read of `path` waits for `release()`. */
  holdRead(path: string): Hold {
    const held = hold()
    this.heldReads.set(`${ROOT}/${path}`, held)
    return held
  }

  /** Every listing of `dir` fails (access denied) until `heal()`. */
  fail(dir: string): void {
    this.failing.add(dir)
  }

  heal(dir: string): void {
    this.failing.delete(dir)
  }

  async list(dir: string) {
    this.lists++
    const held = this.heldLists.get(dir)
    if (held) {
      this.heldLists.delete(dir)
      held.arrive()
      await held.wait
    }
    if (this.failing.has(dir)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    if (!this.exists(dir)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    const names = new Map<string, boolean>()
    for (const file of this.files.keys()) {
      if (!file.startsWith(`${dir}/`)) continue
      const rest = file.slice(dir.length + 1)
      const slash = rest.indexOf('/')
      names.set(slash === -1 ? rest : rest.slice(0, slash), slash !== -1)
    }
    return [...names].map(([name, folder]) => ({ name, folder, file: !folder }))
  }

  async folderTime(dir: string) {
    this.looks++
    const time = this.exists(dir) ? (this.times.get(dir) ?? 0) : null
    const held = this.heldTimes.get(dir)
    if (held) {
      this.heldTimes.delete(dir)
      held.arrive()
      await held.wait
    }
    return time
  }

  async stat(file: string) {
    const entry = this.files.get(file)
    return entry ? { mtimeMs: entry.mtimeMs, size: Buffer.byteLength(entry.text) } : null
  }

  async read(file: string) {
    const entry = this.files.get(file)
    if (!entry) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    const text = entry.text
    const held = this.heldReads.get(file)
    if (held) {
      this.heldReads.delete(file)
      held.arrive()
      await held.wait
    }
    return text
  }
}

/** Lets every call already made by the memory workspace run to its end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve))
}

function setup(limits?: Partial<IndexLimits>, log?: (message: string) => void) {
  const fs = new MemoryFs()
  fs.write(ONE, TILE)
  fs.write(TWO, TILE)
  fs.write(HOME_ONE, HOME)
  let clock = 1_000_000
  const locator = new Locator({ fs, platform: 'linux', now: () => clock, opens: new EditorOpens(), limits, log })
  return { fs, locator, index: locator.index(ROOT), tick: (ms: number) => (clock += ms), now: () => clock }
}

test('a save read on its own before the workspace was ever walked: its identical copy is still offered', async () => {
  const { locator, index } = setup()
  assert.equal(locator.recordSave(ROOT, `${ROOT}/${ONE}`), ONE)
  // The save's own read of the file ends first: the index holds that one copy of the text.
  assert.equal(await index.refreshFile(ONE), hashText(TILE))
  assert.deepEqual(index.lookup(hashText(TILE)), [ONE])
  assert.notEqual(index.whole, true, 'never walked whole')
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { candidates: BOTH, more: 0 })
  assert.equal(index.whole, true)
})

test('a walk in flight that has not reached the copy yet: the locate waits for it to end', async () => {
  const { fs, locator, index } = setup()
  // The walk takes the last folder listed first: app_two, then app_one, held here.
  const listing = fs.holdList(ONE_FOLDER)
  locator.warm(ROOT)
  await listing.reached
  assert.deepEqual(index.lookup(hashText(TILE)), [TWO], 'the walk has read one copy so far')
  // A save of that copy reads it again, in any order with the locate.
  locator.recordSave(ROOT, `${ROOT}/${TWO}`)
  let answer: unknown = 'pending'
  const asked = locator.locate(ROOT, 'ws-1', hashText(TILE)).then((value) => (answer = value))
  await settle()
  assert.equal(answer, 'pending', 'no answer from a workspace walked in part')
  listing.release()
  await asked
  assert.deepEqual(answer, { candidates: BOTH, more: 0 })
})

test('once walked whole, a save then a locate offer both copies with no other walk; a miss walks again only when the index is not fresh', async () => {
  const { fs, locator, index, tick } = setup()
  locator.warm(ROOT)
  await index.refresh()
  const walked = fs.lists
  locator.recordSave(ROOT, `${ROOT}/${ONE}`)
  await settle()
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { candidates: BOTH, more: 0 })
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { path: 'cartridges/app_one/cartridge/templates/default/home.isml' })
  assert.equal(fs.lists, walked, 'a text the index holds is answered with no walk')
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText('unsaved')), null)
  assert.equal(fs.lists, walked, 'a miss on a fresh index walks nothing')
  tick(FRESH_MS)
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText('unsaved')), null)
  assert.ok(fs.lists > walked, 'a miss on an older index walks it again')
})

test('the walk’s read of a file that ends after the save’s read keeps the save’s text', async () => {
  const { fs, locator, index } = setup()
  const read = fs.holdRead(ONE)
  locator.warm(ROOT)
  // The walk asked the file with the copy's text; the save then writes another and reads it.
  await read.reached
  const edited = TILE.replace('tile', 'tile tile--sale')
  fs.write(ONE, edited)
  locator.recordSave(ROOT, `${ROOT}/${ONE}`)
  await settle()
  assert.deepEqual(index.lookup(hashText(edited)), [ONE])
  // The walk's read, of the text the file had before, ends last.
  read.release()
  await index.refresh()
  assert.deepEqual(index.lookup(hashText(edited)), [ONE], 'the newer read is kept')
  assert.deepEqual(index.lookup(hashText(TILE)), [TWO])
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { path: TWO })
})

test('a file saved in a folder the walk had already listed stays in the index the walk leaves', async () => {
  const { fs, locator, index } = setup()
  const listing = fs.holdList(ONE_FOLDER)
  locator.warm(ROOT)
  await listing.reached
  // A third copy, saved where the walk has been: the walk's listing never had it.
  const three = 'cartridges/app_two/cartridge/templates/default/product/tile-copy.isml'
  assert.ok(`${ROOT}/${three}`.startsWith(TWO_FOLDER))
  fs.write(three, TILE)
  locator.recordSave(ROOT, `${ROOT}/${three}`)
  await settle()
  listing.release()
  await index.refresh()
  assert.deepEqual(index.lookup(hashText(TILE)), [ONE, three, TWO].sort())
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { candidates: [ONE, three, TWO].sort(), more: 0 })
  // A file gone from the disk goes with the next walk.
  fs.remove(three)
  await index.refresh()
  assert.deepEqual(index.lookup(hashText(TILE)), BOTH)
})

test('a copy made after a whole walk, into a folder that exists or a cartridge it creates: offered with its original, listing only the folders that changed', async () => {
  const { fs, locator, index } = setup()
  await index.refresh()
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { path: HOME_ONE })
  const walked = fs.lists
  // An override made by copying the base cartridge's file, opened at once: the index is still fresh.
  fs.write(HOME_TWO, HOME)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { candidates: [HOME_ONE, HOME_TWO], more: 0 })
  assert.equal(fs.lists, walked + 1, 'only the folder the copy went into is listed again')
  fs.write(HOME_THREE, HOME)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { candidates: [HOME_ONE, HOME_THREE, HOME_TWO], more: 0 })
  assert.equal(fs.lists, walked + 1 + 5, '`cartridges`, then the four folders the copy created')
  // Copies removed go with the next look.
  fs.remove(HOME_TWO)
  fs.remove(HOME_THREE)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { path: HOME_ONE })
  assert.deepEqual(index.lookup(hashText(TILE)), BOTH)
  assert.equal(index.whole, true)
})

test('a look that read a folder’s time before a copy was made there is not shared by a locate asked after the copy', async () => {
  const { fs, locator, index } = setup()
  await index.refresh()
  const held = fs.holdTime(`${ROOT}/cartridges/app_two/cartridge/templates/default`)
  let first: unknown = 'pending'
  const asked = locator.locate(ROOT, 'ws-1', hashText(HOME)).then((value) => (first = value))
  await held.reached
  fs.write(HOME_TWO, HOME)
  let second: unknown = 'pending'
  const again = locator.locate(ROOT, 'ws-1', hashText(HOME)).then((value) => (second = value))
  await settle()
  assert.equal(second, 'pending', 'the second locate waits for a look of its own')
  held.release()
  await Promise.all([asked, again])
  assert.deepEqual(first, { path: HOME_ONE }, 'asked before the copy existed')
  assert.deepEqual(second, { candidates: [HOME_ONE, HOME_TWO], more: 0 })
})

test('a walk that could not list a folder is not whole: one copy found is never named, and it is walked again only after RETRY_PARTIAL_MS', async () => {
  const { fs, locator, index, tick } = setup()
  const FOUR = `${ROOT}/cartridges/app_four`
  fs.write('cartridges/app_four/cartridge/templates/default/other.isml', 'other')
  fs.fail(FOUR)
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText(HOME)), null, 'the folder not listed may hold a copy')
  assert.equal(index.whole, false)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { candidates: BOTH, more: 0 }, 'several copies found are still offered')
  const walked = fs.lists
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText(HOME)), null)
  assert.equal(fs.lists, walked, 'not walked again on every locate')
  fs.heal(FOUR)
  tick(RETRY_PARTIAL_MS)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { path: HOME_ONE })
  assert.equal(index.whole, true)
})

test('a walk cut at its file limit or its depth limit is not whole: no file is named as the only copy', async () => {
  {
    const { locator, index } = setup({ files: 2 })
    for (const text of [HOME, TILE]) {
      const answer = await locator.locate(ROOT, 'ws-1', hashText(text))
      assert.ok(!(answer && 'path' in answer), 'a cut walk names no file')
    }
    assert.equal(index.whole, false)
    assert.ok(index.files.size <= 2)
  }
  {
    // The root is depth 0: `cartridges` is listed, its cartridges are not.
    const { fs, locator, index } = setup({ depth: 1 })
    fs.write('cartridges/top.isml', 'top')
    assert.equal(await locator.locate(ROOT, 'ws-1', hashText('top')), null)
    assert.equal(index.whole, false)
    assert.deepEqual(index.lookup(hashText('top')), ['cartridges/top.isml'])
  }
})

test('a folder removed while the walk runs is gone, not a failure: the walk stays whole', async () => {
  const { fs, locator, index } = setup()
  fs.write('cartridges/app_four/cartridge/templates/default/other.isml', 'other')
  const listing = fs.holdList(`${ROOT}/cartridges/app_four`)
  locator.warm(ROOT)
  await listing.reached
  fs.remove('cartridges/app_four/cartridge/templates/default/other.isml')
  listing.release()
  await index.refresh()
  assert.equal(index.whole, true)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { path: HOME_ONE })
})

test('a folder whose time is as new as its listing is listed again at every look until its time is older by RACY_MS: a copy made in that tick is found', async () => {
  const { fs, locator, index, now, tick } = setup()
  const DEFAULT_TWO = `${ROOT}/cartridges/app_two/cartridge/templates/default`
  // The folder changed in the very tick the walk lists it.
  fs.setTime(DEFAULT_TWO, now())
  await index.refresh()
  const walked = fs.lists
  // A copy made in that same tick: the folder's time does not move.
  fs.write(HOME_TWO, HOME, { sameTick: true })
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(HOME)), { candidates: [HOME_ONE, HOME_TWO], more: 0 })
  assert.equal(fs.lists, walked + 1, 'only that folder is listed again')
  await index.look()
  assert.equal(fs.lists, walked + 2, 'still as new as its last listing: listed again')
  tick(RACY_MS)
  await index.look()
  assert.equal(fs.lists, walked + 3, 'listed once more, now that its time is older than the listing')
  await index.look()
  assert.equal(fs.lists, walked + 3, 'then trusted')
})

test('a workspace not read whole says why in the worker’s log, by its code, once per cause, when it leaves a file not named', async () => {
  const lines: string[] = []
  const { fs, locator, tick } = setup(undefined, (message) => lines.push(message))
  const FOUR = `${ROOT}/cartridges/app_four`
  fs.write('cartridges/app_four/cartridge/templates/default/other.isml', 'other')
  fs.fail(FOUR)
  assert.deepEqual(await locator.locate(ROOT, 'ws-1', hashText(TILE)), { candidates: BOTH, more: 0 })
  assert.equal(lines.length, 0, 'nothing is withheld yet')
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText(HOME)), null)
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText(HOME)), null)
  tick(RETRY_PARTIAL_MS)
  assert.equal(await locator.locate(ROOT, 'ws-1', hashText(HOME)), null, 'walked again, still not whole')
  assert.equal(lines.length, 1, 'once per workspace and cause')
  const line = lines[0]
  assert.ok(!line.includes(ROOT) && !line.includes('cartridges') && !line.includes('app_'), 'a code only: no path, no name')
  assert.ok(line.endsWith('(list_failed)'), line)
})
