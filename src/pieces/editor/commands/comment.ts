// Ctrl+/ through the editing model: the selected lines commented, or uncommented when they already
// are, as one undo step (`EditorModel.command`), the selection kept on the same text. A script, and
// a template's `<isscript>`, take `//` on each line; a `.properties` file `#`; a template
// `<iscomment>…</iscomment>` around the lines; an `.xml` file `<!-- … -->` around them. Pure: the
// style is chosen by the caller (dom.ts asks syntax.ts whether the lines are a template's script).
import { pos, type Pos } from '../surface/buffer'
import { isEmpty, type EditorModel } from '../surface/model'
import type { Language } from '../highlight/language'
import { breakAfter, selectedLines } from './lines'

/** A comment on each line, or one around the lines. */
export type CommentStyle = { kind: 'line'; token: string } | { kind: 'block'; open: string; close: string; pad: string }

/** The comment a file's language writes; a template's `<isscript>` lines (`inScript`) take a script's. */
export function commentStyle(language: Language, inScript: boolean): CommentStyle {
  switch (language) {
    case 'javascript':
      return { kind: 'line', token: '//' }
    case 'properties':
      return { kind: 'line', token: '#' }
    case 'xml':
      return { kind: 'block', open: '<!--', close: '-->', pad: ' ' }
    case 'isml':
      return inScript ? { kind: 'line', token: '//' } : { kind: 'block', open: '<iscomment>', close: '</iscomment>', pad: '' }
  }
}

/** Comments or uncomments the selected lines; false when read only or nothing changed. */
export function toggleComment(model: EditorModel, style: CommentStyle): boolean {
  if (model.readOnly) return false
  return style.kind === 'line' ? toggleLines(model, style.token) : toggleBlock(model, style)
}

const indentOf = (text: string): number => /^[ \t]*/.exec(text)?.[0].length ?? 0

function toggleLines(model: EditorModel, token: string): boolean {
  const buffer = model.buffer
  const { first, last } = selectedLines(model)
  const lines: string[] = []
  for (let l = first; l <= last; l++) lines.push(buffer.line(l))
  const filled = lines.map((text) => text.trim() !== '')
  const anyFilled = filled.some(Boolean)
  // Every line with text already commented: uncomment them; else comment them (all, when none has text).
  const commented = anyFilled && lines.every((text, k) => !filled[k] || text.slice(indentOf(text)).startsWith(token))
  const column = anyFilled ? Math.min(...lines.filter((_, k) => filled[k]).map(indentOf)) : Math.min(...lines.map(indentOf))
  // Per line: where the change is, how many characters it removed and inserted.
  const edits = new Map<number, { at: number; removed: number; inserted: number }>()
  const changed = lines.map((text, k) => {
    if (anyFilled && !filled[k]) return text
    if (commented) {
      const at = indentOf(text)
      const removed = token.length + (text[at + token.length] === ' ' ? 1 : 0)
      edits.set(first + k, { at, removed, inserted: 0 })
      return text.slice(0, at) + text.slice(at + removed)
    }
    const at = Math.min(column, text.length)
    edits.set(first + k, { at, removed: 0, inserted: token.length + 1 })
    return `${text.slice(0, at)}${token} ${text.slice(at)}`
  })
  let text = changed[0]
  for (let k = 1; k < changed.length; k++) text += breakAfter(model, first + k - 1) + changed[k]
  const keepAtEdge = !isEmpty(model.selection)
  const moved = (p: Pos): Pos => {
    const edit = edits.get(p.line)
    if (!edit) return p
    if (edit.removed > 0) return pos(p.line, p.col <= edit.at ? p.col : Math.max(edit.at, p.col - edit.removed))
    // A caret where the comment goes lands after it; a selection's edge there keeps the comment inside.
    return pos(p.line, p.col > edit.at || (p.col === edit.at && !keepAtEdge) ? p.col + edit.inserted : p.col)
  }
  const { anchor, head } = model.selection
  return model.command(pos(first, 0), pos(last, buffer.line(last).length), text, { anchor: moved(anchor), head: moved(head) }) !== null
}

function toggleBlock(model: EditorModel, style: { open: string; close: string; pad: string }): boolean {
  const buffer = model.buffer
  const { first, last } = selectedLines(model)
  const start = indentOf(buffer.line(first))
  const end = Math.max(buffer.line(last).trimEnd().length, first === last ? start : 0)
  const from = pos(first, start)
  const to = pos(last, end)
  const inner = buffer.slice(from, to)
  const lower = inner.toLowerCase()
  const { open, close, pad } = style
  const keepAtEdge = !isEmpty(model.selection)
  const { anchor, head } = model.selection
  if (lower.startsWith(open) && lower.endsWith(close) && inner.length >= open.length + close.length) {
    // Uncomment: the tags go, with the space each was padded with.
    let openLength = open.length
    if (inner[openLength] === ' ' && inner.length >= open.length + close.length + 1) openLength++
    let closeLength = close.length
    if (inner[inner.length - closeLength - 1] === ' ' && inner.length - closeLength - 1 >= openLength) closeLength++
    const text = inner.slice(openLength, inner.length - closeLength)
    const closeAt = end - closeLength
    const moved = (p: Pos): Pos => {
      let col = p.col
      if (p.line === last && col >= closeAt) col = col >= end ? col - closeLength : closeAt
      if (p.line === first && col >= start) col = col >= start + openLength ? col - openLength : start
      return pos(p.line, col)
    }
    return model.command(from, to, text, { anchor: moved(anchor), head: moved(head) }) !== null
  }
  const before = open + pad
  const after = pad + close
  const moved = (p: Pos): Pos => {
    let col = p.col
    const onFirst = p.line === first && (col > start || (col === start && !keepAtEdge))
    // A selection's edges at the lines' text take the tags inside it; a caret at the end stays before the closing one.
    if (p.line === last && (col > end || (col === end && keepAtEdge))) col += after.length
    if (onFirst) col += before.length
    return pos(p.line, col)
  }
  return model.command(from, to, before + inner + after, { anchor: moved(anchor), head: moved(head) }) !== null
}
