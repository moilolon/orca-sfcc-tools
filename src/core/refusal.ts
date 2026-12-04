// How a refusal crosses from a request's handler to its caller. Orca passes a code thrown through
// `orca.panels.handle` to the panel (or editor frame) only when it is one of the host's own error
// codes (`.orca/types/orca-worker/index.d.ts`: "any other is `action_failed`"), so a refusal of
// the plugin's own (`sandbox_busy`, `line_changed`, `data_file_invalid`…) would arrive as a generic
// failure. Instead the worker answers it as a value, `{ $refusal: { code, … } }`, which Orca passes
// unchanged, and the caller turns that value back into the same thrown error it already catches.
//
// Both sides are bridged by construction, each in one place: the worker's `orca` by core's
// `bridgedOrca` (src/core/bridge.ts), the only `orca` a piece is given; the panel's `plugin` by
// src/panel/bridge.ts, the only module that imports it from Orca; the frame's API by
// `bridgedFrameApi`, which src/pieces/editor/app.ts takes Orca's global through. A test reads every
// module's imports and globals, so none reaches Orca's own. No imports: the panel, the worker and
// the editor's frame load it.

/** The host's own error codes, the ones Orca passes through as they are (`HostErrorCode`). */
export const HOST_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid_request',
  'invalid_params',
  'unknown_method',
  'capability_denied',
  'consent_required',
  'not_permitted',
  'rate_limited',
  'unavailable',
  'action_failed',
  'cancelled',
  'timeout',
  'conflict',
  'too_large'
])

/** The key of an answer that carries a refusal. */
export const REFUSAL_KEY = '$refusal'

/**
 * What crosses with a refusal: its code, and what the error carries besides, already masked
 * where it comes from (a B2cError's `detail` is masked by the runner): never a message.
 */
export type Refusal = { code: string; detail?: string; argument?: number; exitCode?: number }

export type RefusedAnswer = { readonly [REFUSAL_KEY]: Refusal }

/** A code of the plugin's own: lower case words, as every refusal of the plugin is written. */
const PLUGIN_CODE = /^[a-z][a-z0-9_]{0,63}$/

/**
 * The refusal an error stands for: one with a code of the plugin's own that is not one of the
 * host's. A host code (Orca passes it), an error with no code, or a system code (`ENOENT`) is none:
 * it goes on as a thrown error, as before.
 */
export function refusalOf(error: unknown): Refusal | null {
  if (!error || typeof error !== 'object') return null
  const { code, detail, argument, exitCode } = error as { code?: unknown; detail?: unknown; argument?: unknown; exitCode?: unknown }
  if (typeof code !== 'string' || !PLUGIN_CODE.test(code) || HOST_ERROR_CODES.has(code)) return null
  const refusal: Refusal = { code }
  if (typeof detail === 'string') refusal.detail = detail
  if (typeof argument === 'number' && Number.isInteger(argument)) refusal.argument = argument
  if (typeof exitCode === 'number' && Number.isInteger(exitCode)) refusal.exitCode = exitCode
  return refusal
}

/** The answer that carries `code` (and what else a refusal carries): what a bridged handler returns. */
export function refusedAnswer(code: string, extra: Omit<Refusal, 'code'> = {}): RefusedAnswer {
  return { [REFUSAL_KEY]: { ...extra, code } }
}

export function isRefusedAnswer(value: unknown): value is RefusedAnswer {
  if (!value || typeof value !== 'object' || !(REFUSAL_KEY in value)) return false
  const refusal = (value as Record<string, unknown>)[REFUSAL_KEY]
  return !!refusal && typeof refusal === 'object' && typeof (refusal as { code?: unknown }).code === 'string'
}

/** A request's handler, wrapped: a refusal it throws is answered as a value Orca passes through. */
export function bridged<A extends unknown[], R>(handler: (...args: A) => R | Promise<R>): (...args: A) => Promise<R | RefusedAnswer> {
  return async (...args: A) => {
    try {
      return await handler(...args)
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal) return { [REFUSAL_KEY]: refusal }
      throw error
    }
  }
}

/** The error a caller catches for a refusal: its message is its code, with what it carries. */
export class RefusedError extends Error {
  readonly code: string
  readonly detail: string | null
  readonly argument: number | null
  readonly exitCode: number | null
  constructor(refusal: Refusal) {
    super(refusal.code)
    this.name = 'RefusedError'
    this.code = refusal.code
    this.detail = refusal.detail ?? null
    this.argument = refusal.argument ?? null
    this.exitCode = refusal.exitCode ?? null
  }
}

/**
 * A request's answer as its caller takes it: the answer itself, or, for a refusal, the error with
 * its code thrown again. Every `request` of a panel's or a frame's bridge goes through it.
 */
export async function answered<T>(answer: Promise<T>): Promise<T> {
  const value = await answer
  if (isRefusedAnswer(value)) throw new RefusedError(value[REFUSAL_KEY])
  return value
}

/**
 * What Orca does with an error a handler throws, for the tests' stand-ins of its bridge: a host
 * code arrives as it is, any other as `action_failed`.
 */
export function acrossOrca(error: unknown): Error & { code: string } {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  const kept = typeof code === 'string' && HOST_ERROR_CODES.has(code) ? code : 'action_failed'
  return Object.assign(new Error(kept), { code: kept })
}

/** How deep `undefinedIn` looks into a request's input: deeper than any request the plugin sends. */
const UNDEFINED_DEPTH = 32

/**
 * Where a request's input holds `undefined` (`line`, `items[2]`), or null when it holds none. Orca
 * refuses such a request (`invalid_params`), so an optional key is left out, never sent as
 * `undefined`. `bridgedPlugin` checks every request of a panel or an editor frame with it before
 * Orca sees it, so a panel test that mounts a view and presses through it fails on the slip. What
 * goes around that bridge is not checked: the editor's feature tests hand the features fakes of
 * the requests (`features/testing.ts`), and a worker test sends its own inputs. It looks at most
 * `UNDEFINED_DEPTH` levels down.
 */
export function undefinedIn(value: unknown, where = '', depth = 0): string | null {
  if (value === undefined) return where || '(input)'
  if (!value || typeof value !== 'object' || depth >= UNDEFINED_DEPTH) return null
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = undefinedIn(value[index], `${where}[${index}]`, depth + 1)
      if (found) return found
    }
    return null
  }
  for (const key of Object.keys(value)) {
    const found = undefinedIn((value as Record<string, unknown>)[key], where ? `${where}.${key}` : key, depth + 1)
    if (found) return found
  }
  return null
}

/** The error a request whose input holds `undefined` is refused with, as Orca refuses it. */
export function undefinedRefusal(name: unknown, where: string): Error & { code: string; detail: string } {
  return Object.assign(new Error('invalid_params'), { code: 'invalid_params', detail: `${String(name)}: ${where} is undefined` })
}

/** What a caller's bridge to the worker offers: `plugin` of a panel, `api.plugin` of a frame. */
type PluginBridge = { request: (...args: never[]) => Promise<unknown> }

/** Marks a bridge already made, so bridging it again changes nothing. */
const BRIDGED = Symbol('bridged')

/**
 * A copy of Orca's object (which may be frozen, so it is neither changed nor proxied): it inherits
 * from it, holds each of its methods bound to it (so none runs with another `this`), and `own`.
 */
function over<T extends object>(source: T, own: Record<string, unknown>): T {
  const properties: PropertyDescriptorMap = { [BRIDGED]: { value: true } }
  for (const key in source) {
    const value = (source as Record<string, unknown>)[key]
    if (typeof value === 'function') properties[key] = { value: value.bind(source), enumerable: true }
  }
  for (const [key, value] of Object.entries(own)) properties[key] = { value, enumerable: true }
  return Object.create(source, properties) as T
}

/**
 * The bridge to the worker as every caller is given it: Orca's own, with a `request` that takes
 * its answer through `answered`. Nothing else of it changes, and any way of reaching `request` on
 * it (an alias, `.call`, an element access, taking it apart) answers so. The panel's one is
 * `src/panel/bridge.ts`; the frame's, `bridgedFrameApi`.
 */
export function bridgedPlugin<P extends PluginBridge>(source: P): P {
  if ((source as unknown as Record<symbol, unknown>)[BRIDGED]) return source
  const send = source.request as (...args: unknown[]) => Promise<unknown>
  return over(source, {
    request: (...args: unknown[]) => {
      // An `undefined` in the input is refused here, as Orca would, so the slip shows in every test.
      const where = args.length > 1 ? undefinedIn(args[1]) : null
      if (where) return Promise.reject(undefinedRefusal(args[0], where))
      return answered(send.apply(source, args))
    }
  })
}

/**
 * The editor frame's API with its `plugin` bridged: `src/pieces/editor/app.ts` takes Orca's
 * global through it once, and every frame module is handed only this one.
 */
export function bridgedFrameApi<A extends { plugin: PluginBridge }>(api: A): A {
  if ((api as unknown as Record<symbol, unknown>)[BRIDGED]) return api
  return over(api, { plugin: bridgedPlugin(api.plugin) })
}
