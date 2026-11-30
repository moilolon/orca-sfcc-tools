// How a refusal crosses Orca: what counts as one, what it carries, and the bridged `orca`.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { bridgedOrca } from './bridge'
import { acrossOrca, answered, bridged, HOST_ERROR_CODES, refusalOf, refusedAnswer, RefusedError } from './refusal'

test('the host codes are exactly the HostErrorCode of the installed types', () => {
  const types = readFileSync(join(import.meta.dirname, '..', '..', '.orca', 'types', 'orca-host', 'index.d.ts'), 'utf8')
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
