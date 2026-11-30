// How a refusal crosses from a request's handler to its caller. Orca passes a code thrown through
// `orca.panels.handle` to the panel (or editor frame) only when it is one of the host's own error
// codes (`.orca/types/orca-worker/index.d.ts`: "any other is `action_failed`"), so a refusal of
// the plugin's own (`sandbox_busy`, `line_changed`, `data_file_invalid`…) would arrive as a generic
// failure. Instead the worker answers it as a value, `{ $refusal: { code, … } }`, which Orca passes
// unchanged, and the caller turns that value back into the same thrown error it already catches.
//
// The worker side wraps every handler (core's `bridgedOrca`, which is the only `orca` a piece is
// given); the caller side wraps every `plugin.request` in `answered()`. A test walks the sources
// so neither can be left out. No imports: the panel, the worker and the editor's frame load it.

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
 * its code thrown again. Every `plugin.request` of a panel or frame goes through it.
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
