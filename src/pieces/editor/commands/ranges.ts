// The range sources of the commands (the surface's `setRangeSource`, ranges.ts there): find's
// matches, the one selected apart, and the occurrences of the word at the caret, each only on the
// lines drawn and inside the columns in view, so a draw costs what is in view. Pure: no DOM.
import { pos } from '../surface/buffer'
import type { EditorModel } from '../surface/model'
import type { ColumnWindow, RangeMark } from '../surface/ranges'
import type { Finder } from './find'
import { occurrencesIn, wordUnderCaret } from './occurrences'

/** Find's matches in view; the match the selection is, as `find-current`. */
export function findRanges(finder: Finder, first: number, last: number, columns: (line: number) => ColumnWindow): RangeMark[] {
  const current = finder.current()
  const selected = current >= 0 ? finder.matches()[current] : null
  return finder.inLines(first, last, columns).map((m) => ({ from: pos(m.line, m.col), to: pos(m.line, m.end), kind: m === selected ? 'find-current' : 'find' }))
}

/** The word at the caret wherever else it stands in view; none when it stands only there. */
export function occurrenceRanges(model: EditorModel, first: number, last: number, columns: (line: number) => ColumnWindow): RangeMark[] {
  const under = wordUnderCaret(model)
  if (!under || model.composition) return []
  const found = occurrencesIn(model.buffer, under.text, first, last, columns)
  return found.length > 1 ? found.map((o) => ({ from: pos(o.line, o.col), to: pos(o.line, o.end), kind: 'occurrence' })) : []
}
