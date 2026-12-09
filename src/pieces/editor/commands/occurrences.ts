// The other places of the word under the caret: the same name as a whole word, in its own letter
// case, on the lines drawn only and, on a long line, its columns in view (the view asks for those),
// so the cost does not grow with the file or with a line.
// A number is no name. With a selection, only when it is exactly one word. Pure: no DOM, no Orca.
import { samePos, type Pos } from '../surface/buffer'
import { isEmpty, ordered, type EditorModel } from '../surface/model'

const WORD = /[\p{L}\p{N}_$]/u
/** Occurrences drawn at most, past which none are (a name on every line of a long view is noise). */
export const MAX_OCCURRENCES = 500

/** The word the caret is in or touches, or the selection when it is exactly one word; null otherwise. */
export function wordUnderCaret(model: EditorModel): { from: Pos; to: Pos; text: string } | null {
  const selection = model.selection
  const [a, b] = ordered(selection)
  const word = model.wordAt(a)
  if (!word) return null
  if (!isEmpty(selection) && !(samePos(word.from, a) && samePos(word.to, b))) return null
  const text = model.buffer.slice(word.from, word.to)
  if (/^\p{N}+$/u.test(text)) return null
  return { ...word, text }
}

/**
 * Where `word` stands as a whole word on lines `first..last`, in order, inside each line's columns
 * in view when given (so a long line is read only where it is drawn); none past `MAX_OCCURRENCES`.
 */
export function occurrencesIn(
  lines: { line(index: number): string },
  word: string,
  first: number,
  last: number,
  columns?: (line: number) => { from: number; to: number }
): { line: number; col: number; end: number }[] {
  const out: { line: number; col: number; end: number }[] = []
  if (!word) return out
  for (let line = first; line <= last; line++) {
    const text = lines.line(line)
    const inView = columns ? columns(line) : { from: 0, to: text.length }
    // Only the columns in view are searched: a word that ends in them starts at most its length before.
    const start = Math.max(0, inView.from - word.length)
    const piece = text.slice(start, Math.min(text.length, inView.to + word.length))
    for (let found = piece.indexOf(word); found !== -1 && start + found <= inView.to; found = piece.indexOf(word, found + 1)) {
      const at = start + found
      const end = at + word.length
      if ((at > 0 && WORD.test(text[at - 1])) || (end < text.length && WORD.test(text[end]))) continue
      if (out.length === MAX_OCCURRENCES) return []
      out.push({ line, col: at, end })
    }
  }
  return out
}
