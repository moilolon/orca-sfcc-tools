// Which ranges are folded, and where each line of the text is drawn: its row on screen, the lines
// folded away taking none. Folding is the view's only: the text, the offsets of the selection, the
// history and what is saved never change; this state turns a line into a row and back for every
// place that draws one (the text, the gutter, the underlines, the ranges, the halted line, the
// caret and the selection, a pop-up's box, the place under the pointer, scrolling) and tells the
// model's caret moves which lines to step over.
//
// The ranges that can fold come from folding.ts once typing pauses. Between two reads they, and the
// folded ones, follow the text by its changes: a change before a range moves it; a change in it (in
// a line it hides, across its edges, or a line break on its first line) drops it, and unfolds it if
// it was folded, so an edit, an outside write or an undo never leaves text hidden that changed. A
// new read keeps a folded range only where the same range is read again. Nested folded ranges hide
// the union of their lines; unfolding the outer one leaves an inner one folded. Pure: no DOM.
import type { FoldRange } from './folding'

export type { FoldRange }

/** The lines the model's caret moves step over, and how lines and rows map (model.ts). */
export interface HiddenLines {
  /** Whether a line is folded away. */
  isHidden(line: number): boolean
  /** The row a line is drawn on; a hidden line's is the row of the line that folds it. */
  rowOf(line: number): number
  /** The line drawn on a row (rows past the end give the last line). */
  lineOfRow(row: number): number
  /** How many rows the text takes. */
  readonly rowCount: number
}

/** A run of hidden lines, `from` to `to` inclusive, and how many lines are hidden before it. */
type Span = { from: number; to: number; before: number }

const sameRange = (a: FoldRange, b: FoldRange) => a.start === b.start && a.end === b.end

/** Moves a range by a change of lines `fromLine..oldEnd` into `fromLine..newEnd`; null when the change touches it. */
function follow(range: FoldRange, fromLine: number, oldEnd: number, newEnd: number): FoldRange | null {
  if (oldEnd < range.start) {
    const delta = newEnd - oldEnd
    return delta === 0 ? range : { start: range.start + delta, end: range.end + delta }
  }
  if (fromLine > range.end) return range
  // Within the first line, shown, with no line break added or removed: the range stays.
  if (fromLine === range.start && oldEnd === range.start && newEnd === range.start) return range
  return null
}

export class FoldState implements HiddenLines {
  /** The ranges that can fold, by first line. */
  private available: FoldRange[] = []
  private readonly byStart = new Map<number, FoldRange>()
  /** The folded ranges, by first line. */
  private readonly folded = new Map<number, FoldRange>()
  private spans: Span[] = []
  private hiddenCount = 0
  /** Rises with every change of what is folded or can fold, for a draw to tell it changed. */
  version = 0

  constructor(private lineCount: number) {}

  get rowCount(): number {
    return this.lineCount - this.hiddenCount
  }

  /** The ranges that can fold, in the order of their first line. */
  get ranges(): readonly FoldRange[] {
    return this.available
  }

  /** Whether anything is folded. */
  get any(): boolean {
    return this.folded.size > 0
  }

  /** The range a line opens, folded or not; null for none. */
  rangeAt(line: number): FoldRange | null {
    return this.byStart.get(line) ?? this.folded.get(line) ?? null
  }

  /** Whether the range line `line` opens is folded. */
  isFolded(line: number): boolean {
    return this.folded.has(line)
  }

  /** How many lines the range folded at `line` hides; 0 when none is. */
  hiddenBy(line: number): number {
    const range = this.folded.get(line)
    return range ? range.end - range.start : 0
  }

  /** The ranges read from the text now: a folded range stays folded only where it is read again. */
  setRanges(ranges: readonly FoldRange[], lineCount: number): boolean {
    this.lineCount = lineCount
    this.available = ranges.filter((range) => range.end > range.start && range.end < lineCount)
    this.byStart.clear()
    for (const range of this.available) this.byStart.set(range.start, range)
    let unfolded = false
    for (const [start, range] of this.folded) {
      const read = this.byStart.get(start)
      if (!read || !sameRange(read, range)) {
        this.folded.delete(start)
        unfolded = true
      }
    }
    this.rebuild()
    return unfolded
  }

  /** Folds the range line `line` opens; false when it opens none or it is folded already. */
  fold(line: number): boolean {
    const range = this.byStart.get(line)
    if (!range || this.folded.has(line)) return false
    this.folded.set(line, range)
    this.rebuild()
    return true
  }

  /** Unfolds the range folded at line `line`; false when none is. */
  unfold(line: number): boolean {
    if (!this.folded.delete(line)) return false
    this.rebuild()
    return true
  }

  /** Folds or unfolds the range line `line` opens; false when it opens none. */
  toggle(line: number): boolean {
    return this.unfold(line) || this.fold(line)
  }

  /** Unfolds every folded range that hides line `line` (a caret landed there); false when none does. */
  reveal(line: number): boolean {
    if (!this.isHidden(line)) return false
    for (const [start, range] of this.folded) if (start < line && line <= range.end) this.folded.delete(start)
    this.rebuild()
    return true
  }

  /** Unfolds everything; false when nothing was folded. */
  unfoldAll(): boolean {
    if (this.folded.size === 0) return false
    this.folded.clear()
    this.rebuild()
    return true
  }

  /**
   * The text changed: lines `fromLine..oldEnd` became `fromLine..newEnd` (the buffer's change
   * event). Every range follows it; one it touches is dropped, unfolded if it was folded. True when
   * something folded was unfolded.
   */
  applyChange(fromLine: number, oldEnd: number, newEnd: number): boolean {
    this.lineCount += newEnd - oldEnd
    let moved = false
    const available: FoldRange[] = []
    for (const range of this.available) {
      const next = follow(range, fromLine, oldEnd, newEnd)
      if (next !== range) moved = true
      if (next) available.push(next)
    }
    let unfolded = false
    const folded: FoldRange[] = []
    for (const range of this.folded.values()) {
      const next = follow(range, fromLine, oldEnd, newEnd)
      if (next !== range) moved = true
      if (next) folded.push(next)
      else unfolded = true
    }
    // Typing within a line moves nothing: the gutter is not drawn again for it.
    if (!moved) return false
    this.available = available
    this.byStart.clear()
    for (const range of available) this.byStart.set(range.start, range)
    this.folded.clear()
    for (const range of folded) this.folded.set(range.start, range)
    this.rebuild()
    return unfolded
  }

  // ---- lines and rows ----

  /** The span that holds a hidden line, or the index of the first span after it. */
  private spanIndex(line: number): number {
    const spans = this.spans
    let low = 0
    let high = spans.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (spans[middle].to < line) low = middle + 1
      else high = middle
    }
    return low
  }

  isHidden(line: number): boolean {
    if (this.spans.length === 0) return false
    const span = this.spans[this.spanIndex(line)]
    return span !== undefined && span.from <= line && line <= span.to
  }

  rowOf(line: number): number {
    if (this.spans.length === 0) return line
    const index = this.spanIndex(line)
    const span = this.spans[index]
    if (span && span.from <= line) return span.from - 1 - span.before
    // Every span before it is wholly before the line.
    const previous = this.spans[index - 1]
    return line - (previous ? previous.before + previous.to - previous.from + 1 : 0)
  }

  lineOfRow(row: number): number {
    const clamped = Math.max(0, Math.min(row, this.rowCount - 1))
    const spans = this.spans
    // The last span starting at or before the line drawn on this row.
    let low = 0
    let high = spans.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (spans[middle].from - spans[middle].before <= clamped) low = middle + 1
      else high = middle
    }
    const previous = spans[low - 1]
    return clamped + (previous ? previous.before + previous.to - previous.from + 1 : 0)
  }

  /** The first line shown after `line`, or -1 when every line after it is hidden. */
  nextShown(line: number): number {
    let next = line + 1
    if (this.isHidden(next)) next = this.spans[this.spanIndex(next)].to + 1
    return next < this.lineCount ? next : -1
  }

  /** The last line shown before `line`, or -1 when none is. */
  previousShown(line: number): number {
    let previous = line - 1
    if (previous >= 0 && this.isHidden(previous)) previous = this.spans[this.spanIndex(previous)].from - 1
    return previous
  }

  /** Calls `visit` on each line shown on rows `firstRow..lastRow`, in order, with its row. */
  forEachShown(firstRow: number, lastRow: number, visit: (line: number, row: number) => void): void {
    if (lastRow < firstRow || this.rowCount === 0) return
    let line = this.lineOfRow(firstRow)
    for (let row = Math.max(0, firstRow); row <= lastRow && line >= 0 && line < this.lineCount; row++) {
      visit(line, row)
      line = this.nextShown(line)
    }
  }

  /** The runs of lines shown on rows `firstRow..lastRow`, as line ranges: one per gap between folds. */
  shownRuns(firstRow: number, lastRow: number): { first: number; last: number }[] {
    const runs: { first: number; last: number }[] = []
    this.forEachShown(firstRow, lastRow, (line) => {
      const run = runs[runs.length - 1]
      if (run && run.last === line - 1) run.last = line
      else runs.push({ first: line, last: line })
    })
    return runs
  }

  /** The hidden spans again from the folded ranges: their union, in order. */
  private rebuild(): void {
    const ranges = [...this.folded.values()].sort((a, b) => a.start - b.start)
    const spans: Span[] = []
    let hidden = 0
    for (const range of ranges) {
      const from = range.start + 1
      const to = Math.min(range.end, this.lineCount - 1)
      if (to < from) continue
      const last = spans[spans.length - 1]
      if (last && from <= last.to + 1) {
        if (to > last.to) {
          hidden += to - last.to
          last.to = to
        }
        continue
      }
      spans.push({ from, to, before: hidden })
      hidden += to - from + 1
    }
    this.spans = spans
    this.hiddenCount = hidden
    this.version++
  }
}
