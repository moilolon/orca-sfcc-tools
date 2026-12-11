// The index that names an editor's file, over a workspace in memory whose listings and reads a
// test can hold: identical copies are offered whatever order a save, its read of the file and a
// locate come in, and a read or a walk that ends late never undoes a newer one. No timer: each
// order is made by holding a call until the test lets it go.
import { assert, test } from 'orca/testing'
import { EditorOpens } from '../../core/open-file'
import { FRESH_MS, hashText, Locator, type IndexFs } from './locate'

const ROOT = '/ws'
const TILE = '<isinclude template="product/components/price"/>\n<div class="tile">${product.name}</div>\n'
const HOME = '<isdecorate template="common/layout/page">\n    <isslot id="home-main" context="global"/>\n</isdecorate>\n'
const ONE = 'cartridges/app_one/cartridge/templates/default/product/tile.isml'
const TWO = 'cartridges/app_two/cartridge/templates/default/product/tile.isml'
const BOTH = [ONE, TWO]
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
  lists = 0
  private readonly heldLists = new Map<string, ReturnType<typeof hold>>()
  private readonly heldReads = new Map<string, ReturnType<typeof hold>>()
  private clock = 1

  write(path: string, text: string): void {
    this.files.set(`${ROOT}/${path}`, { text, mtimeMs: this.clock++ })
  }

  /** The next listing of `dir` waits for `release()`. */
  holdList(dir: string): Hold {
    const held = hold()
    this.heldLists.set(dir, held)
    return held
  }

  /** The next read of `path` waits for `release()`. */
  holdRead(path: string): Hold {
    const held = hold()
    this.heldReads.set(`${ROOT}/${path}`, held)
    return held
  }

  async list(dir: string) {
    this.lists++
    const held = this.heldLists.get(dir)
    if (held) {
      this.heldLists.delete(dir)
      held.arrive()
      await held.wait
    }
    const names = new Map<string, boolean>()
    for (const file of this.files.keys()) {
      if (!file.startsWith(`${dir}/`)) continue
      const rest = file.slice(dir.length + 1)
      const slash = rest.indexOf('/')
      names.set(slash === -1 ? rest : rest.slice(0, slash), slash !== -1)
    }
    return [...names].map(([name, folder]) => ({ name, folder, file: !folder }))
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

function setup() {
  const fs = new MemoryFs()
  fs.write(ONE, TILE)
  fs.write(TWO, TILE)
  fs.write('cartridges/app_one/cartridge/templates/default/home.isml', HOME)
  let clock = 1_000_000
  const locator = new Locator({ fs, platform: 'linux', now: () => clock, opens: new EditorOpens() })
  return { fs, locator, index: locator.index(ROOT), tick: (ms: number) => (clock += ms) }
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

test('a locate that comes while the save’s read is still running offers both copies', async () => {
  const { fs, locator } = setup()
  const read = fs.holdRead(ONE)
  locator.recordSave(ROOT, `${ROOT}/${ONE}`)
  await read.reached
  let answer: unknown
  const asked = locator.locate(ROOT, 'ws-1', hashText(TILE)).then((value) => (answer = value))
  await settle()
  read.release()
  await asked
  assert.deepEqual(answer, { candidates: BOTH, more: 0 })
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
  fs.files.delete(`${ROOT}/${three}`)
  await index.refresh()
  assert.deepEqual(index.lookup(hashText(TILE)), BOTH)
})
