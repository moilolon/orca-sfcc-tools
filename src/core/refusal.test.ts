// How a refusal crosses Orca: what counts as one, what it carries, and the bridged `orca`.
import { assert, test } from 'orca/testing'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { bridgedOrca } from './bridge'
import { acrossOrca, answered, bridged, bridgedPlugin, HOST_ERROR_CODES, refusalOf, refusedAnswer, RefusedError, undefinedIn, undefinedRefusal } from './refusal'

test('the host codes are exactly the HostErrorCode of the installed types', () => {
  // Written by `orca plugin types .`, which `npm test` and `npm run typecheck` run first: a fresh
  // clone or worktree has none until then.
  const file = join(import.meta.dirname, '..', '..', '.orca', 'types', 'orca-host', 'index.d.ts')
  assert.ok(existsSync(file), 'no typings of the installed Orca: run `npm run types` (npm test runs it first)')
  const types = readFileSync(file, 'utf8')
  const declared = types.match(/export type HostErrorCode = ([^\n]+)/)?.[1] ?? ''
  assert.deepEqual([...HOST_ERROR_CODES].sort(), [...declared.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]).sort())
})

test('a refusal is a plugin code that is not the host’s; it carries its code and what it adds, never its message', () => {
  assert.deepEqual(refusalOf(Object.assign(new Error('secret text'), { code: 'line_changed', detail: 'masked ***', argument: 3, exitCode: 1, extra: 'x' })), {
    code: 'line_changed',
    detail: 'masked ***',
    argument: 3,
    exitCode: 1
  })
  for (const error of [Object.assign(new Error(), { code: 'timeout' }), Object.assign(new Error(), { code: 'ENOENT' }), new Error('plain'), 'text', null]) assert.equal(refusalOf(error), null)
})

test('a bridged handler answers a refusal as a value; answered() throws it again with its code; other errors pass as they were', async () => {
  const refusing = bridged(() => {
    throw Object.assign(new Error('no'), { code: 'sandbox_busy', argument: 1 })
  })
  const answer = await refusing()
  assert.deepEqual(answer, refusedAnswer('sandbox_busy', { argument: 1 }))
  await assert.rejects(answered(Promise.resolve(answer)), (error: unknown) => error instanceof RefusedError && error.code === 'sandbox_busy' && error.argument === 1)
  await assert.rejects(
    bridged(() => {
      throw Object.assign(new Error('late'), { code: 'timeout' })
    })(),
    (error: unknown) => (error as { code?: string }).code === 'timeout'
  )
  assert.equal(await answered(Promise.resolve(42)), 42)
  // What Orca does with what is thrown: a host code stays, any other is a generic failure.
  assert.equal(acrossOrca(Object.assign(new Error(), { code: 'conflict' })).code, 'conflict')
  assert.equal(acrossOrca(Object.assign(new Error(), { code: 'sandbox_busy' })).code, 'action_failed')
})

test('the bridged orca wraps panels.handle over Orca’s frozen API and leaves the rest as it is', async () => {
  let registered: ((input: unknown) => unknown) | null = null
  const posts: unknown[] = []
  const orca = Object.freeze({
    panels: Object.freeze({
      handle: (_name: string, handler: (input: unknown) => unknown) => {
        registered = handler
        return { dispose() {} }
      },
      post: (_event: string, payload: unknown) => void posts.push(payload)
    }),
    log: () => 'logged'
  }) as unknown as OrcaWorkerApi
  const bridgedApi = bridgedOrca(orca)
  assert.equal(bridgedOrca(bridgedApi), bridgedApi, 'wrapped once')
  bridgedApi.panels.handle('probe' as never, (() => {
    throw Object.assign(new Error('x'), { code: 'not_script' })
  }) as never)
  assert.deepEqual(await (registered as unknown as () => Promise<unknown>)(), refusedAnswer('not_script'))
  void bridgedApi.panels.post('probe' as never, 1 as never)
  assert.deepEqual(posts, [1])
  assert.equal((bridgedApi as unknown as { log(): string }).log(), 'logged')
})

test('undefinedIn names where an input holds undefined: a key, a nested key, an array item, the input itself; null when none', () => {
  assert.equal(undefinedIn({ path: 'a.js', line: 3 }), null)
  assert.equal(undefinedIn({ path: 'a.js', line: undefined }), 'line')
  assert.equal(undefinedIn({ query: { file: { path: 'a.js', line: undefined } } }), 'query.file.line')
  assert.equal(undefinedIn({ lines: [1, undefined, 3] }), 'lines[1]')
  assert.equal(undefinedIn({ files: [{ path: 'a.js' }, { path: undefined }] }), 'files[1].path')
  assert.equal(undefinedIn([undefined]), '[0]')
  assert.equal(undefinedIn(undefined), '(input)')
  // The first one found is named; null, false, 0, '' and NaN are values, not undefined.
  assert.equal(undefinedIn({ a: undefined, b: undefined }), 'a')
  assert.equal(undefinedIn({ a: null, b: false, c: 0, d: '', e: Number.NaN, f: [] }), null)
  assert.equal(undefinedIn('text'), null)
})

test('undefinedIn looks 32 levels down and no further, so no input makes it recurse without end', () => {
  const nested = (levels: number): Record<string, unknown> => {
    let value: Record<string, unknown> = { x: undefined }
    for (let i = 0; i < levels; i++) value = { n: value }
    return value
  }
  assert.equal(undefinedIn(nested(31)), `${'n.'.repeat(31)}x`)
  assert.equal(undefinedIn(nested(32)), null, 'past the cut it is not looked for')
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  assert.equal(undefinedIn(cycle), null)
})

test('the bridge refuses a request that holds undefined with invalid_params, before Orca sees it; any other passes', async () => {
  const sent: unknown[][] = []
  const plugin = bridgedPlugin({ request: async (...args: unknown[]) => (sent.push(args), { ok: true }) })
  await assert.rejects(plugin.request('debugger.open', { path: 'a.js', line: undefined }), (error: unknown) => {
    const { code, detail } = error as { code?: string; detail?: string }
    return code === 'invalid_params' && detail === 'debugger.open: line is undefined'
  })
  await assert.rejects(plugin.request('x.y', undefined), (error: unknown) => (error as { code?: string }).code === 'invalid_params')
  assert.deepEqual(sent, [], 'nothing reached Orca')
  assert.deepEqual(await plugin.request('debugger.open', { path: 'a.js' }), { ok: true })
  assert.deepEqual(await plugin.request('debugger.state'), { ok: true })
  assert.deepEqual(sent, [['debugger.open', { path: 'a.js' }], ['debugger.state']])
  const refusal = undefinedRefusal('a.b', 'c')
  assert.deepEqual([refusal.code, refusal.message, refusal.detail], ['invalid_params', 'invalid_params', 'a.b: c is undefined'])
})
