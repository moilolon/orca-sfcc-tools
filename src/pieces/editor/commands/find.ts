// Find and replace over the editing model, with no DOM: a plain-text search (no regular
// expressions offered), in any letter case or the query's own, of any text or whole words only.
// The matches are found again whenever the text changed (an outside write with the bar open
// included), in one pass over the lines, at most `MAX_MATCHES` of them; the bar draws only those on
// the lines in view (`inLines`). A replace changes the buffer through the model, one undo step each
// (`EditorModel.command`): replace one replaces only the match selected, the one the person sees,
// and replace all only when the text is the one the bar last showed. Pure: no DOM, no Orca.
import { comparePos, pos, type Pos } from '../surface/buffer'
import { MAX_COMMAND_EDITS, ordered, type EditorModel } from '../surface/model'

export type FindOptions = { caseSensitive: boolean; wholeWord: boolean }

/** A match, always on one line: the query holds no line break. */
export type Match = { line: number; col: number; end: number }

/** Matches found and counted; past it the bar says "more". Replace all is not held to it. */
export const MAX_MATCHES = 20_000

/** A name's characters, as the model's word moves read them. */
const WORD = /[\p{L}\p{N}_$]/u
const isWordAt = (text: string, at: number): boolean => at >= 0 && at < text.length && WORD.test(text[at])

/** The query as a pattern of its literal characters: every character that means something in one escaped. */
function literal(query: string, options: FindOptions): RegExp {
  return new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), options.caseSensitive ? 'gu' : 'giu')
}

/** The matches of `query` in `lines`, in order and not overlapping, at most `limit`. */
export function findMatches(lines: readonly string[], query: string, options: FindOptions, limit = MAX_MATCHES): { matches: Match[]; capped: boolean } {
  const matches: Match[] = []
  if (!query || /[\r\n]/.test(query)) return { matches, capped: false }
  const pattern = literal(query, options)
  const wordStart = WORD.test(query[0])
  const wordEnd = WORD.test(query[query.length - 1])
  for (let line = 0; line < lines.length; line++) {
    const text = lines[line]
    if (text.length < query.length && options.caseSensitive) continue
    pattern.lastIndex = 0
    for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
      const col = found.index
      const end = col + found[0].length
      if (options.wholeWord && ((wordStart && isWordAt(text, col - 1)) || (wordEnd && isWordAt(text, end)))) {
        // Not a whole word here: one that starts a character later may still be.
        pattern.lastIndex = col + 1
        continue
      }
      if (matches.length === limit) return { matches, capped: true }
      matches.push({ line, col, end })
      if (end === col) pattern.lastIndex = col + 1
    }
  }
  return { matches, capped: false }
}

const startOf = (m: Match): Pos => pos(m.line, m.col)
const endOfMatch = (m: Match): Pos => pos(m.line, m.end)

/** The index of the first match that starts at or after `at` (`matches.length` when none). */
function firstFrom(matches: readonly Match[], at: Pos): number {
  let lo = 0
  let hi = matches.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (comparePos(startOf(matches[mid]), at) < 0) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A column of a line after every match on it was replaced by `length` characters: inside a match, the replacement's start. */
function movedColumn(matches: readonly Match[], line: number, col: number, length: number): number {
  let shift = 0
  for (let k = firstFrom(matches, pos(line, 0)); k < matches.length && matches[k].line === line; k++) {
    const m = matches[k]
    if (m.end <= col) shift += length - (m.end - m.col)
    else if (m.col < col) return m.col + shift
    else break
  }
  return col + shift
}

export class Finder {
  private readonly model: EditorModel
  query = ''
  options: FindOptions = { caseSensitive: false, wholeWord: false }
  private replacementText = ''
  private cache: { version: number; key: string; matches: Match[]; capped: boolean } | null = null

  constructor(model: EditorModel) {
    this.model = model
  }

  /** What replaces a match; a line break in it becomes a space (the query and its replacement are one line). */
  get replacement(): string {
    return this.replacementText
  }

  set replacement(text: string) {
    this.replacementText = text.replace(/\r\n|\r|\n/g, ' ')
  }

  /** The version of the text the matches are of: the buffer's now. */
  get version(): number {
    return this.model.buffer.version
  }

  private found(): { matches: Match[]; capped: boolean } {
    const key = `${this.options.caseSensitive ? 1 : 0}${this.options.wholeWord ? 1 : 0}${this.query}`
    const version = this.model.buffer.version
    if (this.cache?.version !== version || this.cache.key !== key) {
      const { matches, capped } = findMatches(this.model.buffer.lines, this.query, this.options)
      this.cache = { version, key, matches, capped }
    }
    return this.cache
  }

  /** The matches in the text now, at most `MAX_MATCHES`. */
  matches(): readonly Match[] {
    return this.found().matches
  }

  /** Whether there are more matches than were counted. */
  get capped(): boolean {
    return this.found().capped
  }

  /**
   * The matches on lines `first..last` inside each line's columns in view: what the bar draws. Found
   * by halving, so a draw costs the matches in view, not those of the rest of a long line.
   */
  inLines(first: number, last: number, columns?: (line: number) => { from: number; to: number }): Match[] {
    const matches = this.matches()
    const out: Match[] = []
    let k = firstFrom(matches, pos(first, 0))
    while (k < matches.length && matches[k].line <= last) {
      const line = matches[k].line
      const inView = columns ? columns(line) : { from: 0, to: Number.MAX_SAFE_INTEGER }
      // The first match of the line that ends at or after the inView's start: ends grow as starts do.
      let lo = k
      let hi = firstFrom(matches, pos(line + 1, 0))
      const next = hi
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (matches[mid].end < inView.from) lo = mid + 1
        else hi = mid
      }
      for (let j = lo; j < next && matches[j].col <= inView.to; j++) out.push(matches[j])
      k = next
    }
    return out
  }

  /** The index of the match the selection is exactly, or -1. */
  current(): number {
    const matches = this.matches()
    const [a, b] = ordered(this.model.selection)
    const k = firstFrom(matches, a)
    return k < matches.length && comparePos(startOf(matches[k]), a) === 0 && comparePos(endOfMatch(matches[k]), b) === 0 ? k : -1
  }

  private select(m: Match): Match {
    this.model.history.seal()
    this.model.setSelection(startOf(m), endOfMatch(m))
    return m
  }

  /** Selects the first match at or after `from` (wrapping to the first); null when there is none. */
  selectFrom(from: Pos): Match | null {
    const matches = this.matches()
    if (matches.length === 0) return null
    const k = firstFrom(matches, from)
    return this.select(matches[k < matches.length ? k : 0])
  }

  /** A new query or options: the first match at or after `from` is selected. */
  search(query: string, options: FindOptions, from: Pos): Match | null {
    this.query = query
    this.options = { ...options }
    return this.selectFrom(from)
  }

  /** The next match after the selection (after a selected match, at or after a caret), wrapping. */
  next(): Match | null {
    const matches = this.matches()
    if (matches.length === 0) return null
    const at = this.current()
    if (at >= 0) return this.select(matches[(at + 1) % matches.length])
    return this.selectFrom(ordered(this.model.selection)[0])
  }

  /** The match before the selection, wrapping to the last. */
  previous(): Match | null {
    const matches = this.matches()
    if (matches.length === 0) return null
    const k = firstFrom(matches, ordered(this.model.selection)[0])
    return this.select(matches[k > 0 ? k - 1 : matches.length - 1])
  }

  /**
   * Replaces the match selected and selects the next one. With no match selected (the caret
   * elsewhere, or an outside write changed the selected text) nothing is replaced: the next match
   * is selected for the person to see first. True when a match was replaced.
   */
  replaceOne(): boolean {
    if (this.model.readOnly) return false
    const at = this.current()
    if (at < 0) {
      this.next()
      return false
    }
    const m = this.matches()[at]
    const after = pos(m.line, m.col + this.replacementText.length)
    this.model.command(startOf(m), endOfMatch(m), this.replacementText, { anchor: after, head: after })
    this.selectFrom(after)
    return true
  }

  /**
   * Replaces every match as one undo step, when `seen` is the version of the text the bar last
   * showed (a write since, from outside, would replace text the person has not seen counted: then
   * nothing is replaced, and the bar shows the new count). How many were replaced.
   */
  replaceAll(seen: number): number {
    const model = this.model
    if (model.readOnly || seen !== model.buffer.version || !this.query) return 0
    const { matches } = findMatches(model.buffer.lines, this.query, this.options, Number.POSITIVE_INFINITY)
    if (matches.length === 0) return 0
    const buffer = model.buffer
    const replacement = this.replacementText
    // A match never holds a line break, so every line keeps its number: only columns move.
    const moved = (p: Pos): Pos => pos(p.line, movedColumn(matches, p.line, p.col, replacement.length))
    const { anchor, head } = model.selection
    const after = { anchor: moved(anchor), head: moved(head) }
    if (matches.length <= MAX_COMMAND_EDITS) {
      // One edit per match, the last first, so the text between them (and what is drawn on it) stays.
      model.commandEdits(
        matches.map((m) => ({ from: startOf(m), to: endOfMatch(m), text: replacement })).reverse(),
        after
      )
      return matches.length
    }
    const first = matches[0]
    const last = matches[matches.length - 1]
    let text = ''
    let cursor = startOf(first)
    for (const m of matches) {
      text += buffer.slice(cursor, startOf(m)) + replacement
      cursor = endOfMatch(m)
    }
    model.command(startOf(first), endOfMatch(last), text, after)
    return matches.length
  }
}
