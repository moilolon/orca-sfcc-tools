// The editing surface's DOM (spike S9): a hidden textarea at the caret takes every key, IME
// composition and clipboard event, and the editor draws the text itself in a virtualised layer:
// only the lines in view and `OVERSCAN` around them are in the DOM, each line's element kept while
// its tokens stay the same. No contenteditable: the browser never edits the DOM, so the text, the
// history and the colours stay the model's. A gutter holds the line numbers and a column for
// marks (the breakpoints of 7.3). The hooks the language features (7.2, ../features/) draw with: a
// layer of underlines drawn from ranges, a layer for pop-ups, a place's box on screen, the place
// under the pointer, and a callback when the caret moves. The features take keys and clicks before
// the surface does, in the capture phase on `root`, so the surface knows nothing of them. The
// editing commands (../commands/) draw their ranges (find's matches, the occurrences of the word at
// the caret, the matching bracket or tag) through range sources, asked only for the lines drawn and
// the columns in view (ranges.ts); a column's place costs the same on a line of any length (geometry.ts).
// Folding (11.3) is the view's only: the ranges a text can fold are read with the engine's parsers
// once typing pauses (folding.ts), and which are folded turns each line into its row on screen
// (folds.ts) for every layer, the gutter, a pop-up's box, the place under the pointer and scrolling.
// A mark in the gutter folds and unfolds a range, a sign after a folded line unfolds it, and a
// folded range unfolds by itself when the caret lands in it or the text changes in it.
import { format } from '../../../core/i18n'
import { messages } from '../i18n'
import { comparePos, type Pos } from './buffer'
import { Highlighter } from '../highlight/highlighter'
import type { Language } from '../highlight/language'
import { foldRanges, type FoldRange } from './folding'
import { FoldState } from './folds'
import { CLASSES, type LineLexer } from '../highlight/tokens'
import { LineGeometry, LONG_LINE } from './geometry'
import { EditorModel, isEmpty, ordered, visualColumn, type Geometry } from './model'
import { rangeBoxes, type ColumnWindow, type RangeSource } from './ranges'

export type { RangeMark, RangeSource } from './ranges'

/** Lines drawn above and below the visible ones. */
export const OVERSCAN = 30
/** Lines longer than this are drawn without colours. */
export const MAX_COLOURED_LINE = 10_000

export type Typography = { fontFamily?: string; fontSize?: number; fontWeight?: string; lineHeight?: number; fontLigatures?: boolean }

/** A range to underline (7.2's warnings): its tone picks the colour, and `unconfirmed` a dotted line of its own (phase 14). */
export type Underline = { from: Pos; to: Pos; tone: 'error' | 'warning' | 'info' | 'unconfirmed' }

/**
 * A mark in the gutter's mark column (7.3's breakpoints): each kind draws as `ed-mark-<kind>`, and
 * the title says in words what the shape shows.
 */
export type LineMark = { kinds: readonly string[]; title: string }

/** A whole line drawn behind the text (7.3's stopped line), with a label after its end. */
export type LineHighlight = { line: number; kind: string; label: string }

/** Pixels either side of the visible width whose columns a range source is asked for, on a long line. */
export const RANGE_MARGIN_PX = 200

/** How long typing pauses before the ranges that can fold are read again, once the frame is idle. */
export const FOLD_DELAY_MS = 400
/** The longest that read waits for the frame to be idle once typing paused. */
export const FOLD_IDLE_MS = 1_000

/** Runs `run` once the frame is idle (or soon, where it cannot tell); returns how to call it off. */
function whenIdle(run: () => void, timeout: number): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(run, 0)
  return () => clearTimeout(id)
}

const sameRanges = (a: readonly FoldRange[], b: readonly FoldRange[]) => a.length === b.length && a.every((range, k) => range.start === b[k].start && range.end === b[k].end)

/** The texts folding draws: the gutter mark's tooltip and the folded line's sign (the editor's i18n.ts). */
export type FoldWord = (key: 'foldRange' | 'unfoldRange' | 'foldedLine' | 'foldedLines', vars?: { count: number }) => string

/** English, until app.ts gives the editor's words in Orca's language (`setFoldWords`). */
const englishFoldWord: FoldWord = (key, vars) => format(messages.en[key], vars)

const escapeHtml = (text: string) => text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
const escapeAttribute = (text: string) => escapeHtml(text).replace(/"/g, '&quot;')

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (parent) parent.appendChild(node)
  return node
}

/** The line's HTML: a span per token, the text between them escaped as is. */
export function lineHtml(text: string, tokens: readonly number[]): string {
  if (!text) return ''
  if (text.length > MAX_COLOURED_LINE) return escapeHtml(text)
  let html = ''
  let at = 0
  for (let k = 0; k < tokens.length; k += 3) {
    const start = tokens[k]
    const end = tokens[k + 1]
    if (start > at) html += escapeHtml(text.slice(at, start))
    const cls = CLASSES[tokens[k + 2]]
    html += cls === 'plain' ? escapeHtml(text.slice(start, end)) : `<span class="t-${cls}">${escapeHtml(text.slice(start, end))}</span>`
    at = end
  }
  if (at < text.length) html += escapeHtml(text.slice(at))
  return html
}

export type ViewOptions = {
  lexer: LineLexer
  label: string
  isMac?: boolean
}

export class SurfaceView implements Geometry {
  readonly model: EditorModel
  readonly highlighter: Highlighter
  readonly root: HTMLElement
  readonly scroller: HTMLDivElement
  readonly input: HTMLTextAreaElement
  /** Where 7.2 puts its pop-ups (completion, hover, signature): above the text, in the editor's coordinates. */
  readonly popupLayer: HTMLDivElement
  private readonly inner: HTMLDivElement
  private readonly gutter: HTMLDivElement
  private readonly gutterLines: HTMLDivElement
  private readonly textLayer: HTMLDivElement
  private readonly selectionLayer: HTMLDivElement
  private readonly lineLayer: HTMLDivElement
  private readonly underlineLayer: HTMLDivElement
  private readonly compositionLayer: HTMLDivElement
  private readonly caret: HTMLDivElement
  private readonly probe: HTMLSpanElement
  private readonly isMac: boolean
  private canvas: CanvasRenderingContext2D | null = null
  /** Where a column is drawn (geometry.ts): a long line's columns cost what a short one's do. */
  readonly geometry = new LineGeometry(
    () => this.charWidth,
    (text) => (this.canvas ? this.canvas.measureText(text).width : null)
  )
  charWidth = 8
  lineHeight = 20
  private gutterWidth = 48
  private slab = { first: -1, last: -1 }
  private textDirty = true
  private gutterKey = ''
  private readonly lineCache = new WeakMap<object, HTMLDivElement>()
  private queued = false
  private underlines: Underline[] = []
  private marks = new Map<number, LineMark>()
  private readonly caretListeners: ((head: Pos) => void)[] = []
  /** Called when the mark column of a line is clicked (7.3 sets a breakpoint there); null takes no click. */
  onMarkClick: ((line: number) => void) | null = null
  private highlight: LineHighlight | null = null
  private highlightKey = ''
  private readonly highlightLayer: HTMLDivElement
  private readonly rangeLayer: HTMLDivElement
  private readonly rangeSources = new Map<string, RangeSource>()
  private rangeHtml = ''
  private readonly keyHandlers: ((event: KeyboardEvent) => boolean)[] = []
  /** Which ranges are folded, and the row each line is drawn on. */
  readonly folds: FoldState
  /** The language whose ranges fold; none folds nothing. */
  private foldLanguage: Language | null = null
  private foldTimer: ReturnType<typeof setTimeout> | null = null
  private cancelFoldIdle: (() => void) | null = null
  private foldWord: FoldWord = englishFoldWord
  private readonly foldLayer: HTMLDivElement
  private foldHtml = ''
  /** The lines shown on the slab's first and last rows. */
  private slabLines = { first: -1, last: -1 }
  /** How long the last draw took, for the measurements of a live check. */
  lastRenderMs = 0

  constructor(root: HTMLElement, model: EditorModel, options: ViewOptions) {
    this.root = root
    this.model = model
    this.isMac = options.isMac ?? /Mac|iPhone|iPad/.test(navigator.platform)
    this.highlighter = new Highlighter(model.buffer, options.lexer)
    model.geometry = this
    this.folds = new FoldState(model.buffer.lineCount)
    model.hidden = this.folds
    root.classList.add('ed')
    this.scroller = element('div', 'ed-scroller', root)
    this.inner = element('div', 'ed-inner', this.scroller)
    this.gutter = element('div', 'ed-gutter', this.inner)
    this.gutterLines = element('div', 'ed-gutter-lines', this.gutter)
    this.textLayer = element('div', 'ed-text', this.inner)
    this.highlightLayer = element('div', 'ed-highlight', this.textLayer)
    this.selectionLayer = element('div', 'ed-selection', this.textLayer)
    // Above the selection, under the text: a range's frame (find's current match, which is always
    // the selection) is drawn over the selection's fill, never dimmed by it.
    this.rangeLayer = element('div', 'ed-ranges', this.textLayer)
    this.lineLayer = element('div', 'ed-lines', this.textLayer)
    // Over the text: the sign after a folded line takes a click.
    this.foldLayer = element('div', 'ed-folds', this.textLayer)
    this.underlineLayer = element('div', 'ed-underlines', this.textLayer)
    this.compositionLayer = element('div', 'ed-composition', this.textLayer)
    this.caret = element('div', 'ed-caret', this.textLayer)
    this.input = element('textarea', 'ed-input', this.textLayer)
    this.input.setAttribute('autocorrect', 'off')
    this.input.setAttribute('autocapitalize', 'off')
    this.input.setAttribute('autocomplete', 'off')
    this.input.setAttribute('spellcheck', 'false')
    this.input.setAttribute('aria-label', options.label)
    this.input.setAttribute('aria-multiline', 'true')
    this.popupLayer = element('div', 'ed-popups', root)
    this.probe = element('span', 'ed-probe', this.textLayer)
    model.buffer.onChange((fromLine, oldEnd, newEnd) => {
      this.textDirty = true
      // An edit in a folded range unfolds it; ranges after it move with the text.
      if (this.folds.applyChange(fromLine, oldEnd, newEnd)) this.gutterKey = ''
      this.scheduleFolds()
    })
    model.onUpdate(() => {
      // A caret that lands in a folded range (a find, a go to line, a definition, an undo) unfolds it.
      this.revealSelection()
      this.queue()
      for (const listener of this.caretListeners) listener(model.selection.head)
    })
    this.listen()
    this.measure()
    this.render()
    this.scheduleFolds()
  }

  // ---- folding ----

  /** Folding's texts (the gutter mark's tooltip, the folded line's sign), in Orca's language. */
  setFoldWords(word: FoldWord): void {
    this.foldWord = word
    this.foldHtml = ''
    this.foldsChanged()
  }

  /** The language whose ranges fold (the named file's, once it is named); null folds nothing. */
  setFoldLanguage(language: Language | null): void {
    if (language === this.foldLanguage) return
    this.foldLanguage = language
    this.scheduleFolds()
  }

  /**
   * Reads the ranges again once typing pauses for `FOLD_DELAY_MS` and the frame is idle (at most
   * `FOLD_IDLE_MS` later), as the matching bracket is looked for: a change meanwhile calls it off.
   */
  private scheduleFolds(): void {
    this.cancelFoldRead()
    this.foldTimer = setTimeout(() => {
      this.foldTimer = null
      this.cancelFoldIdle = whenIdle(() => {
        this.cancelFoldIdle = null
        this.readFolds()
      }, FOLD_IDLE_MS)
    }, FOLD_DELAY_MS)
  }

  private cancelFoldRead(): void {
    if (this.foldTimer !== null) clearTimeout(this.foldTimer)
    this.foldTimer = null
    this.cancelFoldIdle?.()
    this.cancelFoldIdle = null
  }

  /**
   * Reads the ranges the text can fold now; a folded range stays folded only where it is read again.
   * Past `MAX_FOLDING_CHARACTERS` nothing is read: the ranges read before stay, following the text
   * by its changes. Drawn again only when the ranges changed.
   */
  readFolds(): void {
    this.cancelFoldRead()
    const buffer = this.model.buffer
    const read = this.foldLanguage ? foldRanges(buffer.lines, this.foldLanguage, () => buffer.text()) : []
    if (read === null) return
    const before = this.folds.ranges
    const unfolded = this.folds.setRanges(read, buffer.lineCount)
    if (unfolded || !sameRanges(before, this.folds.ranges)) this.foldsChanged()
  }

  /**
   * Folds the range line `line` opens. A caret or a selection's end in it goes to the end of that
   * line, since a caret cannot stand in lines drawn nowhere: the one way folding changes the
   * selection's offsets (never the text, its offsets or the history; `setSelection` makes no undo
   * step). Unfolding, and the ranges read again, leave the selection where it is.
   */
  fold(line: number): boolean {
    if (!this.folds.fold(line)) return false
    const selection = this.model.selection
    const end = { line, col: this.model.buffer.line(line).length }
    const anchor = this.folds.isHidden(selection.anchor.line) ? end : selection.anchor
    const head = this.folds.isHidden(selection.head.line) ? end : selection.head
    this.foldsChanged()
    if (anchor !== selection.anchor || head !== selection.head) this.model.setSelection(anchor, head)
    return true
  }

  /** Unfolds the range folded at line `line`. */
  unfold(line: number): boolean {
    if (!this.folds.unfold(line)) return false
    this.foldsChanged()
    return true
  }

  /** Folds or unfolds the range line `line` opens (a click on its mark). */
  toggleFold(line: number): boolean {
    return this.folds.isFolded(line) ? this.unfold(line) : this.fold(line)
  }

  /** Unfolds whatever hides the selection's ends. */
  private revealSelection(): void {
    const { anchor, head } = this.model.selection
    const byHead = this.folds.reveal(head.line)
    const byAnchor = this.folds.reveal(anchor.line)
    if (byHead || byAnchor) this.foldsChanged()
  }

  /**
   * What is folded changed: every row drawn again at the next frame, and the scroller's height now,
   * so a reveal that follows (a find, a go to line, a halt into the range) scrolls against the new
   * height: a browser clamps `scrollTop` to the height the content has when it is written.
   */
  private foldsChanged(): void {
    this.textDirty = true
    this.gutterKey = ''
    this.sizeHeight()
    this.queue()
  }

  /** The scroller's content as high as its rows: written before a scroll is read or set, and in each draw. */
  private sizeHeight(): void {
    const height = `${(this.folds.rowCount + 3) * this.lineHeight}px`
    if (this.inner.style.height !== height) this.inner.style.height = height
  }

  /** The y of a line's row in the text layer: a line folded away is drawn nowhere, its fold's line in its place. */
  private rowY(line: number): number {
    return this.folds.rowOf(line) * this.lineHeight
  }

  // ---- hooks for 7.2 and 7.3 ----

  onCaretMove(listener: (head: Pos) => void): void {
    this.caretListeners.push(listener)
  }

  setUnderlines(underlines: Underline[]): void {
    this.underlines = underlines
    this.textDirty = true
    this.queue()
  }

  setLineMarks(marks: Map<number, LineMark>): void {
    this.marks = marks
    this.gutterKey = ''
    this.queue()
  }

  /** Whether the mark column takes a click (7.3: only in a script a breakpoint can go in). */
  setMarksClickable(clickable: boolean): void {
    this.gutter.classList.toggle('ed-gutter-marks', clickable)
  }

  /** The line drawn behind the text, or none (7.3's stopped line). */
  setLineHighlight(highlight: LineHighlight | null): void {
    this.highlight = highlight
    // The halted line is always in view: a fold that hides it opens.
    if (highlight && this.folds.reveal(highlight.line)) this.foldsChanged()
    // Never a key drawHighlight makes: the next draw puts it, or takes it away.
    this.highlightKey = '\u0000'
    this.queue()
  }

  /** Sets (or with null removes) a named source of ranges drawn behind the text; drawn at the next frame. */
  setRangeSource(name: string, source: RangeSource | null): void {
    if (source) this.rangeSources.set(name, source)
    else this.rangeSources.delete(name)
    this.queue()
  }

  /** The ranges a source gives changed: drawn again at the next frame. */
  refreshRanges(): void {
    this.queue()
  }

  /** A key before the editor's own handling: a handler that returns true took it (7.3's F9). */
  addKeyHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.keyHandlers.push(handler)
  }

  /** The position of the text under a point of the window, or null outside the text or past a line's end. */
  posAtPoint(clientX: number, clientY: number): Pos | null {
    const box = this.textLayer.getBoundingClientRect()
    const row = Math.floor((clientY - box.top) / this.lineHeight)
    if (clientX < box.left || row < 0 || row >= this.folds.rowCount) return null
    const line = this.folds.lineOfRow(row)
    const x = clientX - box.left
    if (x > this.x(line, this.model.buffer.line(line).length)) return null
    return { line, col: this.colAt(line, x) }
  }

  /** A position's box in the editor's own coordinates (for a pop-up). */
  boxAt(p: Pos): { x: number; y: number; height: number } {
    const text = this.textLayer.getBoundingClientRect()
    const root = this.root.getBoundingClientRect()
    return { x: text.left - root.left + this.x(p.line, p.col), y: text.top - root.top + this.rowY(p.line), height: this.lineHeight }
  }

  /** The caret's box in the editor's own coordinates (for a pop-up). */
  caretBox(): { x: number; y: number; height: number } {
    return this.boxAt(this.model.selection.head)
  }

  // ---- language, typography, theme ----

  setLexer(lexer: LineLexer): void {
    this.highlighter.setLexer(lexer)
    this.textDirty = true
    this.slab = { first: -1, last: -1 }
    this.queue()
  }

  setTypography(typography: Typography): void {
    const style = this.root.style
    if (typography.fontFamily) style.setProperty('--ed-font', typography.fontFamily)
    if (typography.fontSize && typography.fontSize > 0) style.setProperty('--ed-size', `${typography.fontSize}px`)
    if (typography.fontWeight) style.setProperty('--ed-weight', typography.fontWeight)
    style.setProperty('--ed-ligatures', typography.fontLigatures === false ? 'none' : 'normal')
    const size = typography.fontSize && typography.fontSize > 0 ? typography.fontSize : 13
    const raw = typography.lineHeight ?? 0
    // As Orca's editor reads it: 0 is automatic, a small number a multiple of the font size.
    const height = raw <= 0 ? Math.round(size * 1.5) : raw < 8 ? Math.round(raw * size) : Math.round(raw)
    style.setProperty('--ed-line', `${height}px`)
    this.redrawAll()
  }

  /** After a theme or font change: everything measured and drawn again. */
  redrawAll(): void {
    this.measure()
    this.slab = { first: -1, last: -1 }
    this.gutterKey = ''
    this.textDirty = true
    this.render()
  }

  private measure(): void {
    this.probe.textContent = 'x'.repeat(100)
    const box = this.probe.getBoundingClientRect()
    this.charWidth = box.width / 100 || 8
    const line = parseFloat(getComputedStyle(this.root).getPropertyValue('--ed-line'))
    this.lineHeight = line > 0 ? line : Math.round(box.height) || 20
    const style = getComputedStyle(this.probe)
    if (!this.canvas) this.canvas = document.createElement('canvas').getContext('2d')
    if (this.canvas) this.canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    this.geometry.reset()
    this.probe.textContent = ''
    this.sizeGutter()
  }

  private sizeGutter(): void {
    const digits = Math.max(3, String(this.model.buffer.lineCount).length)
    // The marks' column, the numbers and the fold marks' column.
    const width = Math.round(this.charWidth * digits + 48)
    if (width !== this.gutterWidth) {
      this.gutterWidth = width
      this.gutterKey = ''
    }
    this.root.style.setProperty('--ed-gutter', `${this.gutterWidth}px`)
  }

  // ---- geometry ----

  /** The x of a column in the text layer's coordinates. */
  x(line: number, col: number): number {
    return this.geometry.x(line, this.model.buffer.line(line), col)
  }

  /** The column nearest an x of the text layer, never between the halves of a surrogate pair. */
  colAt(line: number, x: number): number {
    return this.geometry.colAt(line, this.model.buffer.line(line), x)
  }

  /** The columns of a line in view, `RANGE_MARGIN_PX` either side: all of a short line. */
  private columnsInView(line: number): ColumnWindow {
    const length = this.model.buffer.line(line).length
    if (length <= LONG_LINE) return { from: 0, to: length }
    const left = this.scroller.scrollLeft
    const visible = Math.max(this.scroller.clientWidth - this.gutterWidth, 0)
    return { from: this.colAt(line, left - RANGE_MARGIN_PX), to: Math.min(length, this.colAt(line, left + visible + RANGE_MARGIN_PX) + 1) }
  }

  private posFromPoint(clientX: number, clientY: number): Pos {
    const box = this.textLayer.getBoundingClientRect()
    const line = this.folds.lineOfRow(Math.floor((clientY - box.top) / this.lineHeight))
    return { line, col: this.colAt(line, clientX - box.left) }
  }

  // ---- drawing ----

  queue(): void {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      this.render()
    })
  }

  render(): void {
    const started = performance.now()
    const buffer = this.model.buffer
    // Rows on screen: a folded range's hidden lines take none.
    const count = this.folds.rowCount
    const height = this.lineHeight
    const top = this.scroller.scrollTop
    const viewHeight = this.scroller.clientHeight || 400
    const firstVisible = Math.max(0, Math.floor(top / height))
    const lastVisible = Math.min(count - 1, Math.ceil((top + viewHeight) / height))
    if (this.textDirty) {
      let widest = 0
      const lines = buffer.lines
      // In columns as drawn: a tab counts as the columns it takes.
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const width = line.indexOf('\t') === -1 ? line.length : visualColumn(line, line.length)
        if (width > widest) widest = width
      }
      this.sizeHeight()
      this.inner.style.width = `${this.gutterWidth + (widest * 1.2 + 8) * this.charWidth}px`
      this.sizeGutter()
    }
    if (this.textDirty || firstVisible < this.slab.first || lastVisible > this.slab.last || this.slab.first < 0) {
      if (!(this.textDirty && firstVisible >= this.slab.first && lastVisible <= this.slab.last && this.slab.first >= 0)) {
        this.slab = { first: Math.max(0, firstVisible - OVERSCAN), last: Math.min(count - 1, lastVisible + OVERSCAN) }
      }
      this.slab.last = Math.min(Math.max(this.slab.last, lastVisible), count - 1)
      this.slab.first = Math.min(this.slab.first, this.slab.last)
      this.slabLines = { first: this.folds.lineOfRow(this.slab.first), last: this.folds.lineOfRow(this.slab.last) }
      this.drawLines()
    }
    this.textDirty = false
    this.drawGutter()
    this.drawHighlight()
    this.drawFoldSigns()
    this.drawRanges()
    this.drawSelection()
    this.lastRenderMs = performance.now() - started
  }

  private drawLines(): void {
    const { first, last } = this.slab
    this.highlighter.ensure(this.slabLines.last)
    const nodes: HTMLDivElement[] = []
    this.folds.forEachShown(first, last, (i) => {
      const entry = this.highlighter.entry(i)
      let node = entry ? this.lineCache.get(entry) : undefined
      if (!node) {
        node = document.createElement('div')
        node.className = 'ed-line'
        node.innerHTML = lineHtml(this.model.buffer.line(i), this.highlighter.tokens(i))
        if (entry) this.lineCache.set(entry, node)
      }
      nodes.push(node)
    })
    this.lineLayer.style.transform = `translateY(${first * this.lineHeight}px)`
    let current = this.lineLayer.firstChild
    for (const node of nodes) {
      if (node === current) {
        current = current.nextSibling
        continue
      }
      this.lineLayer.insertBefore(node, current)
    }
    while (current) {
      const next = current.nextSibling
      this.lineLayer.removeChild(current)
      current = next
    }
    this.drawUnderlines()
  }

  /** Calls `visit` on each line shown from `from` to `to`, skipping the lines folded away. */
  private forEachShownLine(from: number, to: number, visit: (line: number) => void): void {
    let line = this.folds.isHidden(from) ? this.folds.nextShown(from) : from
    while (line >= 0 && line <= to) {
      visit(line)
      line = this.folds.nextShown(line)
    }
  }

  /** The underlines on the lines drawn; one on a line folded away is not drawn. */
  private drawUnderlines(): void {
    const { first, last } = this.slabLines
    let html = ''
    for (const underline of this.underlines) {
      const from = underline.from.line < first ? { line: first, col: 0 } : underline.from
      const to = underline.to.line > last ? { line: last, col: this.model.buffer.line(last).length } : underline.to
      this.forEachShownLine(Math.max(from.line, first), Math.min(to.line, last), (line) => {
        const a = line === from.line ? from.col : 0
        const b = line === to.line ? to.col : this.model.buffer.line(line).length
        const x0 = this.x(line, a)
        const width = Math.max(this.x(line, b) - x0, this.charWidth)
        html += `<div class="ed-underline ed-${underline.tone}" style="transform:translate(${x0}px,${this.rowY(line)}px);width:${width}px"></div>`
      })
    }
    this.underlineLayer.innerHTML = html
  }

  /** The sign after each folded line drawn: it says how many lines are folded and unfolds them on a click. */
  private drawFoldSigns(): void {
    let html = ''
    if (this.folds.any) {
      this.folds.forEachShown(this.slab.first, this.slab.last, (line, row) => {
        const hidden = this.folds.hiddenBy(line)
        if (hidden === 0) return
        const x = Math.round(this.x(line, this.model.buffer.line(line).length) + this.charWidth * 0.6)
        const label = escapeAttribute(this.foldWord(hidden === 1 ? 'foldedLine' : 'foldedLines', { count: hidden }))
        html += `<span class="ed-fold-sign" data-line="${line}" role="button" title="${label}" aria-label="${label}" style="transform:translate(${x}px,${row * this.lineHeight}px);width:${Math.round(this.charWidth * 2.6)}px"></span>`
      })
    }
    if (html === this.foldHtml) return
    this.foldHtml = html
    this.foldLayer.innerHTML = html
  }

  /** Every source's ranges on the lines drawn; the layer is written only when they changed. */
  private drawRanges(): void {
    const { first, last } = this.slabLines
    let html = ''
    const boxes = rangeBoxes(this.rangeSources.values(), {
      first,
      last,
      // A source is asked for each run of lines shown, never for the lines a fold hides.
      runs: this.folds.any ? this.folds.shownRuns(this.slab.first, this.slab.last) : undefined,
      lineLength: (line) => this.model.buffer.line(line).length,
      columns: (line) => this.columnsInView(line),
      x: (line, col) => this.x(line, col)
    })
    const selection = this.model.selection
    const [from, to] = ordered(selection)
    const selected = !isEmpty(selection)
    // A range on the highlighted line (the halted line, a caller's) is marked `ed-range-highlighted`:
    // a kind whose tint does not show there well enough draws a frame on that line alone.
    const highlighted = this.highlight && !this.folds.isHidden(this.highlight.line) ? this.highlight.line : -1
    for (const box of boxes) {
      // Where the selection covers it, a range is drawn as its frame alone (`ed-range-selected`):
      // its tint is never laid over the selection's, so the text keeps its contrast (commands/styles.ts).
      let inside: [number, number] | null = null
      if (selected && box.line >= from.line && box.line <= to.line) {
        const x0 = box.line === from.line ? this.x(box.line, from.col) : 0
        const x1 = box.line === to.line ? this.x(box.line, to.col) : this.x(box.line, this.model.buffer.line(box.line).length) + this.charWidth / 2
        if (x1 > box.x && x0 < box.x + box.width) inside = [Math.max(x0, box.x), Math.min(x1, box.x + box.width)]
      }
      const parts: [number, number, boolean][] = inside
        ? [
            [box.x, inside[0], false],
            [inside[0], inside[1], true],
            [inside[1], box.x + box.width, false]
          ]
        : [[box.x, box.x + box.width, false]]
      const kind = escapeAttribute(box.kind)
      const y = this.rowY(box.line)
      for (const [x0, x1, covered] of parts) {
        // On whole pixels, so a frame's line is drawn crisp, not spread over two pixels at half
        // strength; the parts of a range split at the selection share their edges.
        const left = Math.round(x0)
        const right = Math.round(x1)
        if (right <= left && (covered || parts.length > 1)) continue
        html += `<div class="ed-range ed-range-${kind}${box.line === highlighted ? ' ed-range-highlighted' : ''}${covered ? ' ed-range-selected' : ''}" style="transform:translate(${left}px,${y}px);width:${Math.max(1, right - left)}px"></div>`
      }
    }
    if (html === this.rangeHtml) return
    this.rangeHtml = html
    this.rangeLayer.innerHTML = html
  }

  private drawGutter(): void {
    const { first, last } = this.slab
    const head = this.model.selection.head.line
    const key = `${first}:${last}:${head}:${this.gutterWidth}:${this.lineHeight}:${this.marks.size}:${this.folds.version}`
    if (key === this.gutterKey) return
    this.gutterKey = key
    let html = ''
    const unfoldWord = escapeAttribute(this.foldWord('unfoldRange'))
    const foldWord = escapeAttribute(this.foldWord('foldRange'))
    // One row per line shown: a line folded away has none, the line that folds it has a closed mark.
    this.folds.forEachShown(first, last, (i) => {
      const mark = this.marks.get(i)
      const kinds = mark ? mark.kinds.map((kind) => ` ed-mark-${kind}`).join('') : ''
      const title = mark ? ` title="${escapeAttribute(mark.title)}" aria-label="${escapeAttribute(mark.title)}"` : ''
      const range = this.folds.rangeAt(i)
      const folded = range !== null && this.folds.isFolded(i)
      const fold = range ? `<span class="ed-fold ${folded ? 'ed-fold-closed' : 'ed-fold-open'}" role="button" aria-expanded="${!folded}" title="${folded ? unfoldWord : foldWord}" aria-label="${folded ? unfoldWord : foldWord}"></span>` : ''
      html += `<div class="ed-gutter-line${i === head ? ' ed-current' : ''}" data-line="${i}"><span class="ed-mark${kinds}"${title}></span>${i + 1}${fold}</div>`
    })
    this.gutterLines.style.transform = `translateY(${first * this.lineHeight}px)`
    this.gutterLines.innerHTML = html
  }

  /** The highlighted line, with its label after the line's text; drawn again only when it moved. */
  private drawHighlight(): void {
    const highlight = this.highlight
    const line = highlight && highlight.line < this.model.buffer.lineCount && !this.folds.isHidden(highlight.line) ? highlight.line : -1
    // Past the sign of a folded line.
    const x = line >= 0 ? this.x(line, this.model.buffer.line(line).length) + this.charWidth * (this.folds.isFolded(line) ? 6 : 3) : 0
    const y = line >= 0 ? this.rowY(line) : 0
    const key = highlight && line >= 0 ? `${line}:${highlight.kind}:${highlight.label}:${x}:${y}:${this.lineHeight}` : ''
    if (key === this.highlightKey) return
    this.highlightKey = key
    if (!highlight || line < 0) {
      this.highlightLayer.innerHTML = ''
      return
    }
    this.highlightLayer.innerHTML = `<div class="ed-highlight-line ed-highlight-${escapeAttribute(highlight.kind)}" style="transform:translateY(${y}px)"><span class="ed-highlight-label" style="left:${x}px">${escapeHtml(highlight.label)}</span></div>`
  }

  private drawSelection(): void {
    const selection = this.model.selection
    const [from, to] = ordered(selection)
    let html = ''
    if (!isEmpty(selection)) {
      this.forEachShownLine(Math.max(from.line, this.slabLines.first), Math.min(to.line, this.slabLines.last), (line) => {
        const x0 = line === from.line ? this.x(line, from.col) : 0
        const x1 = line === to.line ? this.x(line, to.col) : this.x(line, this.model.buffer.line(line).length) + this.charWidth / 2
        html += `<div style="transform:translate(${x0}px,${this.rowY(line)}px);width:${Math.max(x1 - x0, 2)}px"></div>`
      })
    }
    this.selectionLayer.innerHTML = html
    const head = selection.head
    const x = this.x(head.line, head.col)
    const y = this.rowY(head.line)
    this.caret.style.transform = `translate(${x}px,${y}px)`
    this.input.style.transform = `translate(${x}px,${y}px)`
    // The caret shows steadily after a move, then blinks.
    this.caret.classList.remove('ed-blink')
    void this.caret.offsetWidth
    this.caret.classList.add('ed-blink')
    const composition = this.model.composition
    if (composition && composition.text) {
      const end = this.model.buffer.clip({ line: composition.from.line, col: composition.from.col + composition.text.length })
      const x0 = this.x(composition.from.line, composition.from.col)
      const x1 = end.line === composition.from.line ? this.x(end.line, end.col) : x0 + this.charWidth
      this.compositionLayer.innerHTML = `<div style="transform:translate(${x0}px,${this.rowY(composition.from.line)}px);width:${Math.max(x1 - x0, 2)}px"></div>`
    } else if (this.compositionLayer.firstChild) this.compositionLayer.innerHTML = ''
  }

  /** Scrolls so the caret is in view; with `center`, a caret out of view comes to the middle (a find's match). */
  revealCaret(center = false): void {
    const head = this.model.selection.head
    // The height first (lines pasted or unfolded since the last draw), then the scroll.
    this.sizeHeight()
    const top = this.rowY(head.line)
    const scroller = this.scroller
    const outside = top < scroller.scrollTop || top + this.lineHeight > scroller.scrollTop + scroller.clientHeight
    if (center && outside) scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2)
    else if (top < scroller.scrollTop) scroller.scrollTop = top
    else if (top + this.lineHeight > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + this.lineHeight - scroller.clientHeight
    const x = this.x(head.line, head.col)
    const visible = scroller.clientWidth - this.gutterWidth
    if (x < scroller.scrollLeft) scroller.scrollLeft = Math.max(0, x - 40)
    else if (x + 20 > scroller.scrollLeft + visible) scroller.scrollLeft = x + 60 - visible
  }

  /** Puts the caret on a line (1-based, as a stack trace names it) and centres it. */
  revealLine(line: number, column = 1): void {
    const target = this.model.buffer.clip({ line: line - 1, col: Math.max(0, column - 1) })
    // Setting the caret unfolds a range that hides the line, before its row is read.
    this.model.setSelection(target)
    // The height first, then the scroll (see revealCaret).
    this.sizeHeight()
    this.scroller.scrollTop = Math.max(0, this.rowY(target.line) - this.scroller.clientHeight / 2)
    this.render()
  }

  focus(): void {
    this.input.focus({ preventScroll: true })
  }

  // ---- events ----

  private listen(): void {
    const input = this.input
    input.addEventListener('keydown', (event) => this.onKeyDown(event))
    input.addEventListener('beforeinput', (event) => {
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault()
        if (event.inputType === 'historyUndo') this.model.undo()
        else this.model.redo()
        this.revealCaret()
      }
    })
    input.addEventListener('input', () => this.onInput())
    input.addEventListener('compositionstart', () => {
      this.model.startComposition()
      input.value = ''
    })
    input.addEventListener('compositionend', (event) => {
      const text = event.data ?? input.value
      input.value = ''
      this.model.endComposition(text)
      this.revealCaret()
    })
    input.addEventListener('copy', (event) => this.onCopy(event, false))
    input.addEventListener('cut', (event) => this.onCopy(event, true))
    input.addEventListener('paste', (event) => {
      event.preventDefault()
      const text = event.clipboardData?.getData('text/plain')
      if (text) {
        this.model.paste(text)
        this.revealCaret()
      }
    })
    input.addEventListener('focus', () => this.root.classList.add('ed-focused'))
    input.addEventListener('blur', () => {
      this.root.classList.remove('ed-focused')
      this.model.history.seal()
    })
    this.scroller.addEventListener('scroll', () => this.render(), { passive: true })
    this.textLayer.addEventListener('mousedown', (event) => this.onMouseDown(event))
    this.gutter.addEventListener('mousedown', (event) => this.onGutterDown(event))
    new ResizeObserver(() => this.render()).observe(this.scroller)
  }

  private onInput(): void {
    const value = this.input.value
    if (this.model.composition) {
      this.model.updateComposition(value)
      return
    }
    if (!value) return
    this.input.value = ''
    this.model.type(value)
    this.revealCaret()
  }

  private onCopy(event: ClipboardEvent, cut: boolean): void {
    event.preventDefault()
    const text = this.model.selectedText()
    this.input.value = ''
    if (!text) return
    event.clipboardData?.setData('text/plain', text)
    if (cut) {
      this.model.cut()
      this.revealCaret()
    }
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    if (this.keyHandlers.some((handler) => handler(event))) {
      event.preventDefault()
      return
    }
    const handled = this.command(event)
    if (handled) {
      event.preventDefault()
      this.revealCaret()
      return
    }
    const mod = this.isMac ? event.metaKey : event.ctrlKey
    if (mod && !event.altKey && (event.key === 'c' || event.key === 'x' || event.key === 'C' || event.key === 'X')) {
      // A copy or cut event fires only with something selected in the textarea.
      this.input.value = ' '
      this.input.select()
    }
  }

  /** A key that edits or moves; false for one left to the browser or to Orca (Ctrl+S, Ctrl+V, …). */
  private command(event: KeyboardEvent): boolean {
    const model = this.model
    const key = event.key
    const shift = event.shiftKey
    const mod = this.isMac ? event.metaKey : event.ctrlKey
    // A word: Ctrl on Windows and Linux, Option on a Mac.
    const word = this.isMac ? event.altKey : event.ctrlKey
    const page = Math.max(1, Math.floor(this.scroller.clientHeight / this.lineHeight) - 1)
    switch (key) {
      case 'ArrowLeft':
      case 'ArrowRight': {
        const dir = key === 'ArrowLeft' ? -1 : 1
        if (this.isMac && event.metaKey) model.move('lineEdge', dir, shift)
        else model.move(word ? 'word' : 'char', dir, shift)
        return true
      }
      case 'ArrowUp':
      case 'ArrowDown': {
        const dir = key === 'ArrowUp' ? -1 : 1
        if (this.isMac && event.metaKey) model.move('docEdge', dir, shift)
        else if (!this.isMac && event.ctrlKey) {
          this.scroller.scrollTop += dir * this.lineHeight
          return false
        } else model.move('line', dir, shift)
        return true
      }
      case 'PageUp':
      case 'PageDown':
        model.move('page', key === 'PageUp' ? -1 : 1, shift, page)
        this.scroller.scrollTop += (key === 'PageUp' ? -1 : 1) * page * this.lineHeight
        return true
      case 'Home':
      case 'End':
        model.move(mod ? 'docEdge' : 'lineEdge', key === 'Home' ? -1 : 1, shift)
        return true
      case 'Backspace':
      case 'Delete':
        model.deleteBy(key === 'Backspace' ? -1 : 1, word)
        return true
      case 'Enter':
        if (mod || event.altKey) return false
        model.enter()
        return true
      case 'Tab':
        if (mod || event.altKey) return false
        model.tab(shift)
        return true
    }
    if (!mod || event.altKey) return false
    switch (key.toLowerCase()) {
      case 'a':
        model.selectAll()
        return true
      case 'z':
        if (shift) model.redo()
        else model.undo()
        return true
      case 'y':
        if (this.isMac) return false
        model.redo()
        return true
    }
    return false
  }

  private onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    this.focus()
    const target = event.target as HTMLElement | null
    if (target?.classList?.contains('ed-fold-sign')) {
      this.unfold(Number(target.getAttribute('data-line')))
      return
    }
    const model = this.model
    model.history.seal()
    const at = this.posFromPoint(event.clientX, event.clientY)
    let unit: 'char' | 'word' | 'line' = 'char'
    let base: { from: Pos; to: Pos } = { from: at, to: at }
    if (event.detail === 2) {
      const word = model.wordAt(at)
      if (word) {
        unit = 'word'
        base = word
        model.setSelection(word.from, word.to)
      } else model.setSelection(at)
    } else if (event.detail >= 3) {
      unit = 'line'
      base = model.lineAt(at.line)
      model.setSelection(base.from, base.to)
    } else model.setSelection(event.shiftKey ? model.selection.anchor : at, at)
    const anchor = model.selection.anchor
    let last = event
    const extend = (move: MouseEvent) => {
      const to = this.posFromPoint(move.clientX, move.clientY)
      if (unit === 'char') model.setSelection(anchor, to)
      else {
        const around = unit === 'word' ? (model.wordAt(to) ?? { from: to, to }) : model.lineAt(to.line)
        if (comparePos(to, base.from) < 0) model.setSelection(base.to, around.from)
        else model.setSelection(base.from, around.to)
      }
    }
    // Dragging past the edge scrolls.
    const timer = setInterval(() => {
      const box = this.scroller.getBoundingClientRect()
      const dy = last.clientY < box.top ? last.clientY - box.top : last.clientY > box.bottom ? last.clientY - box.bottom : 0
      if (dy) {
        this.scroller.scrollTop += dy
        extend(last)
      }
    }, 30)
    const move = (next: MouseEvent) => {
      last = next
      extend(next)
    }
    const up = () => {
      clearInterval(timer)
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  private onGutterDown(event: MouseEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    this.focus()
    const box = this.inner.getBoundingClientRect()
    const row = Math.floor((event.clientY - box.top) / this.lineHeight)
    if (row < 0 || row >= this.folds.rowCount) return
    const line = this.folds.lineOfRow(row)
    const target = event.target as HTMLElement | null
    if (target?.classList.contains('ed-fold')) {
      this.toggleFold(line)
      return
    }
    if (target?.classList.contains('ed-mark') && this.onMarkClick) {
      this.onMarkClick(line)
      return
    }
    // A line number selects its line.
    const range = this.model.lineAt(line)
    this.model.setSelection(range.from, range.to)
  }
}
