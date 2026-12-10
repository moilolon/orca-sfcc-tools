// Moving and duplicating whole lines through the editing model, each one undo step
// (`EditorModel.commandEdits`), the selection moving with the lines. A selection that ends at the
// start of a line does not take that line. A move is two edits: the line passed over is taken out
// with its break and written again on the other side of the block, so the block's own text is never
// replaced (what is drawn on it, the problems' underlines, moves with it). The line passed over and
// the block's last line exchange their breaks, the block's other lines keep theirs: a CRLF or LF
// file keeps its breaks, and the last line of the file keeps having none when it had none. The
// breakpoints' marks follow a moved or duplicated line by the debugger's line diff, as for any
// edit. Pure: no DOM, no Orca.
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
  const { anchor, head } = model.selection
  const after = { anchor: shifted(anchor, dir), head: shifted(head, dir) }
  if (dir < 0) {
    // The line above, with its break, out; then after the block's last line, with that break.
    const above = first - 1
    const text = buffer.line(above)
    const lineBreak = breakAfter(model, above)
    const end = pos(last - 1, buffer.line(last).length)
    return model.commandEdits([{ from: pos(above, 0), to: pos(first, 0), text: '' }, { from: end, to: end, text: lineBreak + text }], after) !== null
  }
  // The line below, with the break before it, out; then before the block's first line, with that break.
  const below = last + 1
  const text = buffer.line(below)
  const lineBreak = breakAfter(model, last)
  return model.commandEdits([{ from: pos(last, buffer.line(last).length), to: pos(below, text.length), text: '' }, { from: pos(first, 0), to: pos(first, 0), text: text + lineBreak }], after) !== null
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
