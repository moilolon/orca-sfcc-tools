// The bridge by construction: no module but its one wrapper reaches Orca's own bridge to the
// worker, so every request and every handler crosses with its refusal's code (src/core/refusal.ts).
//
// - The panel's `plugin` is imported from Orca only by src/panel/bridge.ts, which bridges it.
// - The frame's API is read from Orca's global only by src/pieces/editor/app.ts, through
//   `bridgedFrameApi`, once.
// - The worker's API comes only as `activate`'s argument (src/worker/worker.ts), which only
//   `bridgedOrca` takes; every piece is given that one.
//
// Imports are static, so the rules on them are complete. The rules are read on each module's raw
// text, comments and strings included: nothing can hide from them, and a word they refuse in a
// comment is reworded. Then, at run time, every way of reaching `request` or `handle` on the
// bridged objects (an alias, an element access, taking them apart, `.call`) still carries a refusal.
import { assert, test } from 'orca/testing'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { bridgedOrca } from './bridge'
import { bridgedFrameApi, bridgedPlugin, refusedAnswer, RefusedError } from './refusal'
import type { OrcaWorkerApi } from 'orca/worker'

/** The one module that imports `plugin` from Orca: the panel's bridge. */
const PANEL_BRIDGE = 'panel/bridge.ts'
/** The one module that reads Orca's global, and the one way it may. */
const FRAME_APP = 'pieces/editor/app.ts'
const FRAME_GLOBAL = 'bridgedFrameApi(globalThis.orca)'
/** The worker's entry, where Orca's own worker API arrives, and the one use it may have. */
const WORKER_ENTRY = 'worker/worker.ts'
const WORKER_HOST = ['activate(host: OrcaWorkerApi)', 'bridgedOrca(host)']
/** What the panel and the frame start from: every module they import is held to the global rules. */
const ENTRIES = ['panel/panel.tsx', 'panel/panel.check.ts', 'pieces/editor/main.ts', 'pieces/editor/main-view.ts']

/** Members of a global object the panel or the frame may read: none of them reaches Orca's API. */
const GLOBAL_MEMBERS: Record<string, string[]> = {
  globalThis: ['crypto'],
  window: ['addEventListener', 'removeEventListener'],
  self: [],
  eval: [],
  Function: [],
  Reflect: [],
  defaultView: []
}

/** A whole line of comment: no code can follow it on the line. */
function commentLine(line: string): boolean {
  const text = line.trim()
  if (text.startsWith('//')) return true
  if (!text.startsWith('*') && !text.startsWith('/*')) return false
  const end = text.indexOf('*/')
  return end === -1 || end === text.length - 2
}

/**
 * Whether an offset is inside a string of single quotes, on a line where that can be told for sure:
 * one with no other quote, no backslash and no slash (so no escape, regular expression or comment
 * can change what the quotes delimit). Anywhere else the answer is no.
 */
function inPlainString(source: string, at: number): boolean {
  const start = source.lastIndexOf('\n', at - 1) + 1
  const line = lineAt(source, at)
  if (/["`\\/]/.test(line)) return false
  return (source.slice(start, at).match(/'/g)?.length ?? 0) % 2 === 1
}

/**
 * Whether the word at an offset names a member, not a value: an object's key or a type's member
 * (`orca: OrcaWorkerApi`, `window: 'Lines…'`), first on its line or after `{`, `,` or `readonly`.
 */
function memberName(source: string, at: number, length: number): boolean {
  if (!/^[ \t]*:(?!:)/.test(source.slice(at + length))) return false
  const before = source.slice(source.lastIndexOf('\n', at - 1) + 1, at)
  return /^\s*(?:readonly\s+)?$|[{,]\s*$/.test(before)
}

/** The line of an offset, for a message. */
function lineAt(source: string, at: number): string {
  const start = source.lastIndexOf('\n', at - 1) + 1
  const end = source.indexOf('\n', at)
  return source.slice(start, end === -1 ? undefined : end)
}

function lineNumber(source: string, at: number): number {
  return source.slice(0, at).split('\n').length
}

/**
 * The import declarations of Orca's modules a module may hold: names only, from `orca` or one of
 * its subpaths, at the start of a line. Any other mention of such a module (a default or namespace
 * import, `export … from`, `import()`, `require`, a bare `import 'orca'`) is refused.
 */
const ORCA_IMPORT = /^import\s+(type\s+)?\{([^{}]*)\}\s*from\s*'(orca(?:\/[\w-]+)?)'\s*;?[ \t]*$/gm
/**
 * Every way an ES module loads another: `from` (an import or an export), a bare `import '…'`, a
 * dynamic `import(…)` whatever its argument, `require` and `createRequire`. Only the loads of
 * Orca's modules ORCA_IMPORT matches are taken; any dynamic import is refused, as its argument can
 * be computed.
 */
const MODULE_LOADS = /\bfrom\s*(['"`])orca(?:\/[\w-]+)?\1|\bimport\s*(['"`])orca|(?<![\w$.])import\s*\(|\brequire\s*\(\s*(['"`])orca|\bcreateRequire\b/g

/**
 * What would let a request or a handler slip by the bridge, in a set of modules (their paths
 * relative to `src/`, with `/`): empty when there is none.
 */
function bridgeViolations(modules: Map<string, string>): string[] {
  const found: string[] = []
  const refuse = (path: string, source: string, at: number, why: string) =>
    found.push(`${path}:${lineNumber(source, at)}: ${why}: ${lineAt(source, at).trim().slice(0, 80)}`)

  for (const [path, source] of modules) {
    // Orca's modules: imported by name, never `plugin` but in the panel's bridge, and only types of
    // the others (`orca/worker`, `orca/frame`), but the check tools of `orca/testing`.
    const imports = new Set<number>()
    for (const match of source.matchAll(ORCA_IMPORT)) {
      const [whole, typeOnly, names, module] = match
      const at = match.index ?? 0
      imports.add(at + whole.search(/\bfrom\s*'orca/))
      if (typeOnly) continue
      for (const raw of names.split(',')) {
        const name = raw.trim()
        if (!name || /^type\s/.test(name)) continue
        const imported = name.split(/\s+as\s+/)[0].trim()
        if (module === 'orca' && (imported === 'plugin' || imported === 'default') && path !== PANEL_BRIDGE)
          refuse(path, source, at, `Orca's own ${imported} imported outside ${PANEL_BRIDGE}`)
        if (module !== 'orca' && module !== 'orca/testing') refuse(path, source, at, `a value of ${module}, which gives only types`)
      }
    }
    for (const match of source.matchAll(MODULE_LOADS)) {
      const at = match.index ?? 0
      // A whole line of comment loads nothing.
      if (imports.has(at) || commentLine(lineAt(source, at))) continue
      refuse(path, source, at, 'a module loaded otherwise than by an import of names')
    }
  }

  // The panel's and the frame's modules: Orca's global never read but by the frame's app, through
  // its bridge, and the word `orca` never written as a name (`window.orca`, `self.orca`, a bare
  // `orca`) on any line that can hold code: in a string too.
  for (const path of reachable(modules)) {
    const source = modules.get(path) ?? ''
    for (const match of source.matchAll(/(?<![\w$])orca(?![\w$])/g)) {
      const at = match.index ?? 0
      if (commentLine(lineAt(source, at))) continue
      // The module's name in an import ORCA_IMPORT took, or `declare module` of a protocol.
      const quoted = /'$/.test(source.slice(at - 1, at)) && /^orca(?:\/[\w-]+)?'/.test(source.slice(at))
      if (quoted && /(?:\bfrom|^declare module)\s*'$/m.test(source.slice(Math.max(0, at - 16), at))) continue
      // Orca's theme variables in the frame's stylesheet (`var(--orca-…)`).
      if (source.slice(at - 2, at) === '--' && source[at + 4] === '-') continue
      if (inPlainString(source, at) || memberName(source, at, 4)) continue
      if (path === FRAME_APP && source.slice(at - FRAME_GLOBAL.length + 5, at + 5) === FRAME_GLOBAL) continue
      refuse(path, source, at, 'Orca reached by name, not through its bridge')
    }
    const frameGlobals = [...source.matchAll(/globalThis\.orca\b/g)]
    if (path === FRAME_APP && frameGlobals.length !== 1) refuse(path, source, 0, `Orca's global read ${frameGlobals.length} times, not once`)
    for (const match of source.matchAll(/(?<![\w$.])(globalThis|window|self|eval|Function|Reflect)(?![\w$])|defaultView/g)) {
      const at = match.index ?? 0
      const word = match[1] ?? 'defaultView'
      const rest = source.slice(at + word.length)
      const member = rest.match(/^\.([\w$]+)/)?.[1]
      if (member && GLOBAL_MEMBERS[word]?.includes(member)) continue
      if (path === FRAME_APP && word === 'globalThis' && member === 'orca') continue
      if (commentLine(lineAt(source, at))) continue
      // A word in a string or an object's key (`text('window')`, `window: 'Lines…'`), not a name.
      if (inPlainString(source, at) || memberName(source, at, word.length)) continue
      refuse(path, source, at, `the global ${word} read, which could reach Orca's own API`)
    }
  }

  // The worker's entry: Orca's worker API, its `activate`'s argument, goes only to `bridgedOrca`.
  const entry = modules.get(WORKER_ENTRY)
  if (entry !== undefined) {
    const uses = [...entry.matchAll(/(?<![\w$.])host(?![\w$])/g)].filter((match) => !commentLine(lineAt(entry, match.index ?? 0)))
    const forms = uses.map((match) => WORKER_HOST.find((form) => entry.slice((match.index ?? 0) - form.indexOf('host'), (match.index ?? 0) - form.indexOf('host') + form.length) === form))
    forms.forEach((form, index) => {
      if (!form) refuse(WORKER_ENTRY, entry, uses[index].index ?? 0, "Orca's own worker API used outside bridgedOrca")
    })
    for (const form of WORKER_HOST) if (!forms.includes(form)) refuse(WORKER_ENTRY, entry, 0, `no ${form}`)
  }
  return found
}

/** The modules the panel and the frame load: their entries and every relative import, whole. */
function reachable(modules: Map<string, string>): string[] {
  const seen = new Set<string>()
  const queue = ENTRIES.filter((path) => modules.has(path))
  while (queue.length > 0) {
    const path = queue.pop() as string
    if (seen.has(path)) continue
    seen.add(path)
    // Any relative module named, in an import or an export, a comment's included (more, never
    // fewer), but a type-only one, which TypeScript erases and so loads nothing.
    const source = (modules.get(path) ?? '').replace(/^(?:import|export)\s+type\s[^;'"]*?\bfrom\s*'[^'\n]+'/gm, '')
    for (const match of source.matchAll(/['"](\.\.?\/[^'"\n]+)['"]/g)) {
      const base = join(dirname(path), match[1]).split(sep).join('/')
      const target = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => modules.has(candidate))
      if (target && !seen.has(target)) queue.push(target)
    }
  }
  return [...seen]
}

/** Every module of `src/` but the tests and their helpers. */
function sourceModules(): Map<string, string> {
  const root = join(import.meta.dirname, '..')
  const modules = new Map<string, string>()
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|(^|[-.])testing\.ts$|test-support\.ts$/.test(entry.name))
        modules.set(relative(root, path).split(sep).join('/'), readFileSync(path, 'utf8'))
    }
  }
  walk(root)
  return modules
}

/** A scratch tree: the plugin's own modules, with some laid over them. */
function withScratch(scratch: Record<string, string>): Map<string, string> {
  const modules = sourceModules()
  for (const [path, source] of Object.entries(scratch)) modules.set(path, source)
  return modules
}

test('review round 7: no module but the bridges reaches Orca’s own request or handler', () => {
  const modules = sourceModules()
  assert.deepEqual(bridgeViolations(modules), [])
  // The rules cover what the panel and the frame load.
  const loaded = reachable(modules)
  for (const path of [PANEL_BRIDGE, FRAME_APP, 'core/refusal.ts', 'pieces/editor/features/requests.ts', 'pieces/editor/debug/attach.ts'])
    assert.ok(loaded.includes(path), `${path} is held to the global rules`)
})

test('review round 7: each of the reviewer’s ten ways round the bridge, written against Orca’s own, is refused', () => {
  // A panel view, a frame module and the worker's entry, each as a scratch module laid over the
  // plugin's own, imported by a module the panel or the frame loads so the global rules hold.
  const view = 'pieces/scratch/section.tsx'
  const frame = 'pieces/editor/scratch.ts'
  const cases: Array<[string, Record<string, string>]> = [
    ['1. an import alias', { [view]: `import { plugin as host } from 'orca'\nexport const probe = () => host.request('probe.a', {})` }],
    ['2. an alias of plugin', { [view]: `import { plugin } from 'orca'\nconst p = plugin\nexport const probe = () => p.request('probe.a', {})` }],
    ['3. an element access', { [view]: `import { plugin } from 'orca'\nexport const probe = () => plugin['request']('probe.a', {})` }],
    ['4. plugin taken from the frame’s global', { [frame]: `const api = globalThis.orca\nconst { plugin: pl } = api\nexport const probe = () => pl.request('probe.a', {})` }],
    ['5. plugin held in an object', { [view]: `import { plugin } from 'orca'\nconst o = { r: plugin }\nexport const probe = () => o.r.request('probe.a', {})` }],
    ['6. handle by element access on Orca’s own worker API', { [WORKER_ENTRY]: `export function createActivate() {\n  return async function activate(host: OrcaWorkerApi) {\n    host.panels['handle']('probe.a', () => null)\n  }\n}` }],
    ['7. a re-export', { [view]: `export { plugin as sfccPlugin } from 'orca'\nexport const probe = 1` }],
    ['8. another file using the re-export', { 'pieces/scratch/reexport.ts': `export { plugin as sfccPlugin } from 'orca'`, [view]: `import { sfccPlugin } from './reexport'\nexport const probe = () => sfccPlugin.request('probe.a', {})` }],
    ['9. orca.plugin.request', { [frame]: `export const probe = () => orca.plugin.request('probe.a', {})` }],
    ['10. request.call', { [view]: `import { plugin } from 'orca'\nexport const probe = () => plugin.request.call(plugin, 'probe.a', {})` }],
    // And the other ways to Orca's module or global.
    ['a namespace import', { [view]: `import * as O from 'orca'\nexport const probe = () => O.plugin.request('probe.a', {})` }],
    ['a dynamic import', { [view]: `export const probe = async () => (await import('orca')).plugin.request('probe.a', {})` }],
    ['window.orca', { [frame]: `export const probe = () => (window as never as { orca: { plugin: { request: (n: string) => void } } }).orca.plugin.request('probe.a')` }],
    ['a computed global', { [frame]: `const key = ['or', 'ca'].join('')\nexport const probe = () => globalThis[key].plugin.request('probe.a', {})` }],
    ['Reflect on a global', { [frame]: `export const probe = () => Reflect.get(self, 'o' + 'rca').plugin.request('probe.a', {})` }],
    ['the frame’s global read twice', { [FRAME_APP]: `${readFileSync(join(import.meta.dirname, '..', FRAME_APP), 'utf8')}\nconst raw = globalThis.orca` }]
  ]
  for (const [name, scratch] of cases) {
    const modules = withScratch(scratch)
    // Loaded by the panel or the frame, as a view or a frame module would be.
    if (scratch[view]) modules.set('panel/panel.tsx', `${modules.get('panel/panel.tsx')}\nimport '../pieces/scratch/section'`)
    if (scratch[frame]) modules.set('pieces/editor/main.ts', `${modules.get('pieces/editor/main.ts')}\nimport './scratch'`)
    assert.ok(bridgeViolations(modules).length > 0, `${name} passed`)
  }
})

/** Orca's own bridges, made up: frozen as Orca's are, each answering a refusal as a value. */
function made(): { plugin: { request: (name: string, input?: unknown) => Promise<unknown>; on: (name: string) => string } } {
  const plugin = Object.freeze({
    request: async (_name: string) => refusedAnswer('made_up_refusal', { argument: 1 }),
    on(this: unknown, name: string) {
      return this === plugin ? `on ${name}` : 'another this'
    }
  })
  return Object.freeze({ plugin })
}

const refusedWithCode = (error: unknown) => error instanceof RefusedError && error.code === 'made_up_refusal' && error.argument === 1

test('review round 7: on the bridged objects, every way of reaching request or handle carries the refusal', async () => {
  const api = bridgedFrameApi(made())
  const plugin = bridgedPlugin(made().plugin)
  const p = plugin
  const o = { r: plugin }
  const { plugin: pl } = api
  const { request } = plugin
  const forms: Array<[string, () => Promise<unknown>]> = [
    ['1. under another name', () => p.request('probe.a', {})],
    ['2. an alias', () => p.request('probe.a', {})],
    ['3. an element access', () => plugin['request']('probe.a', {})],
    ['4. taken from the frame’s api', () => pl.request('probe.a', {})],
    ['5. held in an object', () => o.r.request('probe.a', {})],
    ['8. a re-export, the bridge’s own', () => o.r.request('probe.a', {})],
    ['10. request.call', () => plugin.request.call(plugin, 'probe.a', {})],
    ['request taken apart', () => request('probe.a', {})],
    ['request applied to Orca’s own', () => plugin.request.apply(made().plugin, ['probe.a', {}])],
    ['request bound', () => plugin.request.bind(null)('probe.a', {})]
  ]
  for (const [name, call] of forms) await assert.rejects(call(), (error: unknown) => refusedWithCode(error) || assert.fail(name))
  // Nothing else of Orca's changes, and a method keeps Orca's own object as its `this`.
  assert.equal(api.plugin.on('x'), 'on x')
  assert.equal(plugin.on('x'), 'on x')
  assert.equal(bridgedPlugin(plugin), plugin, 'bridged once')
  assert.equal(bridgedFrameApi(api), api, 'bridged once')

  // 6. The worker's handle, reached by an element access, taken apart or aliased: each wraps.
  const handlers: Array<(...args: unknown[]) => unknown> = []
  const host = Object.freeze({
    panels: Object.freeze({
      handle: (_name: string, handler: (...args: unknown[]) => unknown) => {
        handlers.push(handler)
        return { dispose() {} }
      }
    })
  }) as unknown as OrcaWorkerApi
  const orca = bridgedOrca(host)
  const refuse = () => {
    throw Object.assign(new Error('refused'), { code: 'made_up_refusal' })
  }
  const { panels } = orca
  const handle = orca.panels.handle
  ;(orca.panels['handle'] as (name: string, handler: () => unknown) => unknown)('probe.a', refuse)
  panels.handle('probe.b', refuse as never)
  ;(handle as (name: string, handler: () => unknown) => unknown)('probe.c', refuse)
  assert.equal(handlers.length, 3)
  for (const handler of handlers) assert.deepEqual(await handler(), refusedAnswer('made_up_refusal'))
})
