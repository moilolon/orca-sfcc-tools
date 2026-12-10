// The boxes of the ranges drawn behind the text (find's matches, occurrences, the matching bracket),
// for the view's range layer. A source is asked for the lines drawn and, on each, the columns in
// view (`ColumnWindow`: the whole line when it is short, else the columns under the visible width
// and a margin around it), and gives only the ranges there; each range is cut to those columns, at
// most `MAX_RANGE_BOXES` boxes are laid out, and each box costs two x's of the geometry (geometry.ts,
// whose cost does not grow with the line). So a draw costs what is in view, whatever the length of
// a line or the number of ranges out of view. With ranges folded (folds.ts), a source is asked for
// each run of lines shown, never for the lines a fold hides. Pure: no DOM.
import type { Pos } from './buffer'

/** A range drawn behind the text, as `ed-range ed-range-<kind>`. */
export type RangeMark = { from: Pos; to: Pos; kind: string }

/** The columns of a line a draw shows: `from` to `to`, half-open. */
export type ColumnWindow = { from: number; to: number }

/**
 * The ranges a source has on lines `first..last`, the lines drawn, inside each line's `columns`:
 * asked on every draw, so it reads only what is there.
 */
export type RangeSource = (first: number, last: number, columns: (line: number) => ColumnWindow) => readonly RangeMark[]

/** Boxes laid out per draw at most: a view never shows more ranges than this. */
export const MAX_RANGE_BOXES = 2_000

export type RangeBox = { kind: string; line: number; x: number; width: number }

export type RangeLayout = {
  first: number
  last: number
  /** The runs of lines shown, when a fold hides some of `first..last`; none means all of them. */
  runs?: readonly { first: number; last: number }[]
  lineLength(line: number): number
  columns(line: number): ColumnWindow
  x(line: number, col: number): number
}

/** Every source's ranges on the lines drawn, cut to the columns in view, as boxes. */
export function rangeBoxes(sources: Iterable<RangeSource>, layout: RangeLayout): RangeBox[] {
  const boxes: RangeBox[] = []
  if (layout.first < 0 || layout.last < layout.first) return boxes
  const windows = new Map<number, ColumnWindow>()
  const columns = (line: number): ColumnWindow => {
    let inView = windows.get(line)
    if (!inView) {
      inView = layout.columns(line)
      windows.set(line, inView)
    }
    return inView
  }
  const runs = layout.runs ?? [{ first: layout.first, last: layout.last }]
  for (const source of sources) {
    for (const { first, last } of runs) {
      for (const range of source(first, last, columns)) {
        const fromLine = Math.max(range.from.line, first)
        const toLine = Math.min(range.to.line, last)
        for (let line = fromLine; line <= toLine; line++) {
          const inView = columns(line)
          const a = Math.max(line === range.from.line ? range.from.col : 0, inView.from)
          const b = Math.min(line === range.to.line ? range.to.col : layout.lineLength(line), inView.to)
          // Out of view on this line; an empty range in view still draws a sliver.
          if (b < a) continue
          if (boxes.length === MAX_RANGE_BOXES) return boxes
          const x0 = layout.x(line, a)
          boxes.push({ kind: range.kind, line, x: x0, width: Math.max(layout.x(line, b) - x0, 2) })
        }
      }
    }
  }
  return boxes
}
