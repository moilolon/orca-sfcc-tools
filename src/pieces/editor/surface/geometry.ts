// Where a column of a line is drawn, and the column under an x, for the view (view.ts). A line of
// up to `LONG_LINE` characters is measured as it always was: its prefix walked (ASCII, tabs to
// `TAB_SIZE` stops) or, past ASCII, its expanded prefix measured. A longer line (a minified script)
// keeps a checkpoint every `STEP` characters, the width and the expanded column there, built once
// per text of the line: a column then costs at most `STEP` characters from its checkpoint, whatever
// the line's length, so drawing a range, the caret or the selection at the end of a 600 KB line
// costs what it costs at its start. `work` counts the characters walked, for the tests. Pure.
import { TAB_SIZE } from './model'

/** Lines longer than this keep checkpoints. */
export const LONG_LINE = 1_024
/** The characters between two checkpoints of a long line. */
export const STEP = 256
/** Long lines whose checkpoints are kept at once; past it the oldest go. */
export const KEPT_LINES = 64

type Entry = { text: string; px: Float64Array; vcol: Int32Array }

const isAscii = (text: string) => !/[^\x00-\x7f]/.test(text)

export class LineGeometry {
  /** Characters walked or measured since the counter was last reset: the cost of the draws. */
  work = 0
  private readonly cache = new Map<number, Entry>()

  /**
   * `charWidth` is the width of one ASCII character; `measure` the width of a text (the canvas's),
   * or null where none can be measured (each character then counts one width).
   */
  constructor(
    private readonly charWidth: () => number,
    private readonly measure: (text: string) => number | null
  ) {}

  /** After a font change: every checkpoint is measured again. */
  reset(): void {
    this.cache.clear()
  }

  /** The text from `start` with its tabs expanded, the expanded text so far `column` long. */
  private expand(text: string, column: number): string {
    if (text.indexOf('\t') === -1) return text
    let out = ''
    let v = column
    for (const c of text) {
      if (c === '\t') {
        const n = TAB_SIZE - (v % TAB_SIZE)
        out += ' '.repeat(n)
        v += n
      } else {
        out += c
        v += c.length
      }
    }
    return out
  }

  /** The width of a piece of a line, drawn from expanded column `column`; and its expanded length. */
  private width(piece: string, column: number): { px: number; columns: number } {
    this.work += piece.length
    if (isAscii(piece)) {
      let v = column
      for (let i = 0; i < piece.length; i++) v = piece.charCodeAt(i) === 9 ? v + TAB_SIZE - (v % TAB_SIZE) : v + 1
      return { px: (v - column) * this.charWidth(), columns: v - column }
    }
    const expanded = this.expand(piece, column)
    return { px: this.measure(expanded) ?? expanded.length * this.charWidth(), columns: expanded.length }
  }

  private entry(line: number, text: string): Entry {
    const kept = this.cache.get(line)
    if (kept && kept.text === text) return kept
    const steps = Math.floor(text.length / STEP) + 1
    const px = new Float64Array(steps)
    const vcol = new Int32Array(steps)
    for (let k = 1; k < steps; k++) {
      const { px: w, columns } = this.width(text.slice((k - 1) * STEP, k * STEP), vcol[k - 1])
      px[k] = px[k - 1] + w
      vcol[k] = vcol[k - 1] + columns
    }
    const entry = { text, px, vcol }
    this.cache.delete(line)
    this.cache.set(line, entry)
    if (this.cache.size > KEPT_LINES) this.cache.delete(this.cache.keys().next().value as number)
    return entry
  }

  /** The x of column `col` of line `line`, whose text is `text`. */
  x(line: number, text: string, col: number): number {
    const at = Math.max(0, Math.min(col, text.length))
    if (text.length <= LONG_LINE) return this.width(text.slice(0, at), 0).px
    const entry = this.entry(line, text)
    const k = Math.floor(at / STEP)
    return entry.px[k] + this.width(text.slice(k * STEP, at), entry.vcol[k]).px
  }

  /** The column nearest an x, never between the halves of a surrogate pair. */
  colAt(line: number, text: string, x: number): number {
    if (x <= 0) return 0
    let lo = 0
    let hi = text.length
    if (text.length > LONG_LINE) {
      // The checkpoint before x first, then the columns after it.
      const { px } = this.entry(line, text)
      let a = 0
      let b = px.length - 1
      while (a < b) {
        const mid = (a + b + 1) >> 1
        if (px[mid] <= x) a = mid
        else b = mid - 1
      }
      lo = a * STEP
      hi = Math.min(text.length, (a + 1) * STEP)
    }
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((this.x(line, text, mid - 1) + this.x(line, text, mid)) / 2 <= x) lo = mid
      else hi = mid - 1
    }
    const c = text.charCodeAt(lo - 1)
    return c >= 0xd800 && c <= 0xdbff ? lo - 1 : lo
  }
}
