// Which view of the panel is open, and how a view leads to another. The panel keeps the view last
// picked in the bar here; a piece's view calls `openSetup()` from a notice whose fix is in the
// setup view, so no piece needs to know how the panel keeps its views; and a view whose header has a
// refresh calls `refreshSetup()` from it, so its one refresh reads the setup again too.
import { atom, set } from 'orca'
import { SETUP_VIEW, VIEW_KEY } from './views'

/** The view last picked in the bar, kept across runs of the plugin. The panel reads it. */
export const lastView = atom<string | null>(VIEW_KEY, null, { persist: 'plugin' })

/** Opens a view: a piece id or the setup view. */
export function openView(view: string): void {
  set(lastView, view)
}

/** Opens the setup view: where a missing environment, dw.json or b2c is explained. */
export function openSetup(): void {
  set(lastView, SETUP_VIEW)
}

let setupReader: (() => void) | null = null

/**
 * Reads the setup again, b2c's version with it, as the status line's refresh does. A view whose
 * header has a refresh (`refreshes` of its section) calls it from that refresh: the status line
 * leaves its own out while the view is open, so one press does both reads.
 */
export function refreshSetup(): void {
  setupReader?.()
}

/** The panel says how the setup is read again; what it returns lets go of it. */
export function readSetupWith(reader: () => void): () => void {
  setupReader = reader
  return () => {
    if (setupReader === reader) setupReader = null
  }
}
