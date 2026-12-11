// What the language features draw, as plain data: the controllers decide it with no DOM (tested in
// Node), and dom.ts draws it in the surface's pop-up layer and underline layer.
import type { Pos } from '../surface/buffer'
import type { Underline } from '../surface/view'
import type { Block } from './markdown'

/**
 * A line of a pop-up: code (a signature, a name), text, a muted note, or a problem by its severity.
 * A description read from Markdown (markdown.ts) holds its `blocks`, drawn in place of `text`,
 * which is then their words for a test.
 */
/** A line of a pop-up: `unconfirmed` is the section of a name that cannot be confirmed (phase 14). */
export type Section = { tone: 'code' | 'text' | 'muted' | 'error' | 'warning' | 'info' | 'unconfirmed'; text: string; blocks?: Block[] }

export type ListItemView = {
  label: string
  /** A signature, a type, a folder, the storefronts. */
  detail: string | null
  /** The kind as a word (`method`, `template`), or a place's line. */
  note: string | null
  deprecated: boolean
}

/** A list under a place: the completion list, or the places a definition or references lead to. */
export type ListView = {
  role: 'completion' | 'definition' | 'references'
  anchor: Pos
  /** A title over the places (`3 references to price`); none over the completion list. */
  title: string | null
  items: ListItemView[]
  selected: number
  /** The selected completion item's description, once read. */
  description: Section[] | null
  /** The documentation page of the selected completion item, once its description is read. */
  link?: string | null
}

/**
 * The one pointer pop-up over a range: while a thread is halted, the debugger's value of the name
 * first; then what the engine says of it, and the problems there. `label` names it for a screen
 * reader when it holds a value. The first `fixed` sections (the value and the signature) stay above
 * the part that scrolls; the rest (the description, the problems) scroll under them.
 */
export type HoverView = { anchor: Pos; sections: Section[]; fixed: number; link: string | null; label: string | null }

/** A debugger value at a place while a thread is halted (7.3): its range in the text, a label and its lines. */
export type DebugValue = { from: number; to: number; label: string; sections: Section[] }

/** The value of the name at an offset while halted; null when not halted or nothing has one. */
export type ValueAt = (offset: number) => Promise<DebugValue | null>

/** Signature help over the line: the active signature split around its active parameter. */
export type SignatureView = { anchor: Pos; before: string; active: string; after: string; note: string | null; sections: Section[] }

/** A one-line message at a place, gone at the next key: nothing found, a file that did not open. */
export type HintView = { anchor: Pos; text: string }

/** Where the features draw; one of each at a time, null hides it. */
export type FeatureUi = {
  list(view: ListView | null): void
  hover(view: HoverView | null): void
  signature(view: SignatureView | null): void
  hint(view: HintView | null): void
  underlines(list: Underline[]): void
}
