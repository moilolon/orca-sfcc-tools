// The worker's side of src/core/refusal.ts: the `orca` every piece is given, and core uses itself,
// whose `panels.handle` wraps each handler so a refusal of the plugin's own crosses to the panel
// as a value (Orca turns any thrown code that is not the host's into `action_failed`). Everything
// else of `orca` is the host's, untouched.
//
// Orca's worker API is frozen, so it is not changed nor proxied: the bridged one inherits from it
// and has `panels` of its own, which inherits from Orca's and has `handle` of its own.
import type { OrcaWorkerApi } from 'orca/worker'
import { bridged } from './refusal'

/** Marks an `orca` already bridged, so wrapping it again changes nothing. */
const BRIDGED = Symbol('bridged')

type Handle = (name: string, handler: (...args: unknown[]) => unknown) => ReturnType<OrcaWorkerApi['panels']['handle']>

export function bridgedOrca(orca: OrcaWorkerApi): OrcaWorkerApi {
  if ((orca as unknown as Record<symbol, unknown>)[BRIDGED]) return orca
  const original = orca.panels
  const handle: Handle = (name, handler) => (original.handle as Handle).call(original, name, bridged(handler))
  const panels = Object.create(original, { handle: { value: handle } }) as OrcaWorkerApi['panels']
  return Object.create(orca, { panels: { value: panels }, [BRIDGED]: { value: true } }) as OrcaWorkerApi
}
