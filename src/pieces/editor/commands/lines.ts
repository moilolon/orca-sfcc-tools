// Moving and duplicating whole lines through the editing model, each one undo step
// (`EditorModel.command`), the selection moving with the lines. A selection that ends at the start
// of a line does not take that line. Line breaks stay where they were: a move swaps the lines'
// texts and leaves each break in its place, so a CRLF, LF or mixed file keeps its breaks and the
// last line keeps having none when it had none. The breakpoints' marks follow a moved or duplicated
// line by the debugger's line diff, as for any edit. Pure: no DOM, no Orca.
import { pos, type Pos } from '../surface/buffer'
import { ordered, type EditorModel } from '../surface/model'

/** The lines a selection covers: a selection ending at a line's start leaves that line out. */
export function selectedLines(model: EditorModel): { first: number; last: number } {
  const [a, b] = ordered(model.selection)
  return { first: a.line, last: b.col === 0 && b.line > a.line ? b.line - 1 : b.line }
}

/** The break written after a line ('' after the last one). */
export function breakAfter(model: EditorModel, line: number): string {
  const buffer = model.buffer
  if (line >= buffer.lineCount - 1) return ''
  return buffer.slice(pos(line, buffer.line(line).length), pos(line + 1, 0))
}

const shifted = (p: Pos, lines: number): Pos => pos(p.line + lines, p.col)

/** Moves the selected lines one line up (-1) or down (1); false at the top or bottom, or read only. */
export function moveLines(model: EditorModel, dir: -1 | 1): boolean {
  if (model.readOnly) return false
  const buffer = model.buffer
  const { first, last } = selectedLines(model)
  if ((dir < 0 && first === 0) || (dir > 0 && last >= buffer.lineCount - 1)) return false
  const lo = dir < 0 ? first - 1 : first
  const hi = dir < 0 ? last : last + 1
  const texts: string[] = []
  for (let l = lo; l <= hi; l++) texts.push(buffer.line(l))
  // The line passed over goes to the other side of the block; the breaks between stay in place.
  if (dir < 0) texts.push(texts.shift() as string)
  else texts.unshift(texts.pop() as string)
  let text = texts[0]
  for (let k = 1; k < texts.length; k++) text += breakAfter(model, lo + k - 1) + texts[k]
  const { anchor, head } = model.selection
  return model.command(pos(lo, 0), pos(hi, buffer.line(hi).length), text, { anchor: shifted(anchor, dir), head: shifted(head, dir) }) !== null
}

/** Copies the selected lines below them and selects the copy; false when read only. */
export function duplicateLines(model: EditorModel): boolean {
  if (model.readOnly) return false
  const buffer = model.buffer
  const { first, last } = selectedLines(model)
  const block = buffer.slice(pos(first, 0), pos(last, buffer.line(last).length))
  // The copy follows the last line with that line's own break, or the file's usual one after the last line.
  const lineBreak = breakAfter(model, last) || buffer.eol
  const at = pos(last, buffer.line(last).length)
  const count = last - first + 1
  const { anchor, head } = model.selection
  return model.command(at, at, lineBreak + block, { anchor: shifted(anchor, count), head: shifted(head, count) }) !== null
}
