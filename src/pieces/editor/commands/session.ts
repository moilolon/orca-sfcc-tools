// What the find bar does, with no DOM: which part is open (find, find and replace, go to line), the
// query it starts with, where an incremental search starts from, the count it shows and the
// version of the text that count is of (so replace all never replaces text the person did not see
// counted). bar.ts draws it and turns its events into these calls; tests drive it in Node.
import type { Pos } from '../surface/buffer'
import { isEmpty, ordered, type EditorModel } from '../surface/model'
import { Finder, type FindOptions } from './find'
import { parseGoto } from './goto'

export type BarMode = 'find' | 'replace' | 'goto'

/** What the bar's count says: the match selected (0 for none) of how many, and whether there are more. */
export type FindSummary = { current: number; total: number; capped: boolean }

/** The count in words. */
export function countText(summary: FindSummary, word: (key: 'matchOf' | 'matchOfMore' | 'matchCount' | 'matchCountMore' | 'matchOne' | 'noMatches', vars?: Record<string, number>) => string): string {
  const { current, total, capped } = summary
  if (total === 0) return word('noMatches')
  if (current > 0) return word(capped ? 'matchOfMore' : 'matchOf', { current, total })
  if (capped) return word('matchCountMore', { total })
  return total === 1 ? word('matchOne') : word('matchCount', { total })
}

export class FindSession {
  readonly model: EditorModel
  readonly finder: Finder
  mode: BarMode | null = null
  /** Where the next incremental search starts: the selection's start when the bar opened or a match was moved to. */
  private origin: Pos = { line: 0, col: 0 }
  /** The version of the text the bar's count was last taken of. */
  seen = -1

  constructor(model: EditorModel) {
    this.model = model
    this.finder = new Finder(model)
  }

  get options(): FindOptions {
    return this.finder.options
  }

  /**
   * Opens a part of the bar: find and replace start from the selection when it is one line, else
   * from the last query, else from the word at the caret. The query to show.
   */
  start(mode: BarMode): string {
    this.mode = mode
    const model = this.model
    const [a, b] = ordered(model.selection)
    this.origin = a
    if (mode === 'goto') return ''
    let query = this.finder.query
    if (!isEmpty(model.selection) && a.line === b.line) query = model.selectedText()
    else if (!query) {
      const word = model.wordAt(model.selection.head)
      if (word) query = model.buffer.slice(word.from, word.to)
    }
    if (query) this.finder.search(query, this.finder.options, a)
    else this.finder.query = ''
    return query
  }

  close(): void {
    this.mode = null
  }

  /** The query or the options changed: the first match from where the search started, else the selection back there. */
  search(query: string, options: FindOptions = this.finder.options): void {
    const found = this.finder.search(query, options, this.origin)
    if (!found) this.model.setSelection(this.origin)
  }

  next(): void {
    if (this.finder.next()) this.origin = ordered(this.model.selection)[0]
  }

  previous(): void {
    if (this.finder.previous()) this.origin = ordered(this.model.selection)[0]
  }

  replaceOne(): boolean {
    const done = this.finder.replaceOne()
    this.origin = ordered(this.model.selection)[0]
    return done
  }

  /**
   * Replaces every match when the count shown is of the text now: how many, and whether it was
   * refused because the text changed since the count (the bar says so; its next count is of the
   * text now, so a second press replaces).
   */
  replaceAll(): { replaced: number; refused: boolean } {
    const replaced = this.finder.replaceAll(this.seen)
    const refused = replaced === 0 && !this.model.readOnly && this.finder.query !== '' && this.seen !== this.finder.version
    return { replaced, refused }
  }

  /** The count to show, which records the version of the text it is of. */
  summary(): FindSummary {
    const finder = this.finder
    const matches = finder.matches()
    this.seen = finder.version
    return { current: finder.current() + 1, total: matches.length, capped: finder.capped }
  }

  /** Goes to the place a go-to text names, 1-based; false when it names none. */
  goto(text: string, reveal: (line: number, column: number) => void): boolean {
    const target = parseGoto(text, this.model.buffer.lineCount)
    if (!target) return false
    reveal(target.line, target.column)
    return true
  }
}
