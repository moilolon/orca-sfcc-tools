// Brackets and quotes closed as they are opened, through the editing model (`EditorModel.typingAid`),
// never fighting the person:
// - an opener pairs only where the next character is a space, the line's end or a closer, and never
//   inside a string or a comment where the highlighter's lexer can tell (`contextAt`); a quote after
//   a letter or digit is an apostrophe and stays alone; a `.properties` value is text, so a quote
//   there never pairs; in a template `${` pairs even inside an attribute's value;
// - typing a closer the aid put (and nothing has moved past) types over it;
// - Backspace between an empty pair removes both (a quote only when it opens a string);
// - with a selection, an opener wraps it;
// - Enter between `(`, `[` or `{` and its closer puts the closer on its own line.
// Pure: no DOM, no Orca. The context comes from the highlighter (../highlight/), read only.
import { comparePos, endOf, pos, samePos, type Change, type Pos } from '../surface/buffer'
import { isEmpty, ordered, type EditorModel, type TypingAid } from '../surface/model'
import type { Highlighter } from '../highlight/highlighter'
import type { Language } from '../highlight/language'
import { CLASSES } from '../highlight/tokens'

/** What a place of the text is in: code (or markup), a string, a comment. */
export type Context = 'code' | 'string' | 'comment'

const PAIRS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' }
const QUOTES = new Set(['"', "'", '`'])
const CLOSERS = new Set([')', ']', '}', '"', "'", '`'])
/** The characters before which an opener may pair: a space, a closer or a separator. */
const PAIR_BEFORE = /[\s)\]}>;,:]/
const WORD = /[\p{L}\p{N}_$]/u

/** The highlighter's classes that read as a string, and as a comment (by name, so a class added later is simply not one). */
const STRING_CLASSES = new Set(['string', 'regex', 'escape', 'value'].map((name) => (CLASSES as readonly string[]).indexOf(name)).filter((i) => i >= 0))
const COMMENT_CLASS = (CLASSES as readonly string[]).indexOf('comment')

/**
 * The context of a place by the highlighter's tokens: inside a token (not at its edge), or at the
 * end of a line where a comment or an unclosed string runs on.
 */
export function highlightContext(highlighter: Highlighter, lines: { line(index: number): string }): (p: Pos) => Context {
  return (p) => {
    const tokens = highlighter.tokens(p.line)
    const text = lines.line(p.line)
    for (let k = 0; k < tokens.length; k += 3) {
      const start = tokens[k]
      const end = tokens[k + 1]
      if (start >= p.col) break
      const cls = tokens[k + 2]
      const kind: Context = cls === COMMENT_CLASS ? 'comment' : STRING_CLASSES.has(cls) ? 'string' : 'code'
      if (kind === 'code') continue
      if (p.col < end) return kind
      if (p.col === end && end === text.length) {
        const token = text.slice(start, end)
        if (kind === 'comment' && !/(\*\/|-->)$/.test(token)) return kind
        if (kind === 'string' && (token.length === 1 || token[token.length - 1] !== token[0])) return kind
      }
    }
    return 'code'
  }
}

/** A place moved through a change; null when the change removed it. */
export function mapPos(p: Pos, change: Change): Pos | null {
  if (comparePos(p, change.from) < 0) return p
  const oldEnd = endOf(change.from, change.removed)
  if (comparePos(p, oldEnd) < 0) return null
  return p.line === oldEnd.line ? pos(change.end.line, change.end.col + p.col - oldEnd.col) : pos(p.line + change.end.line - oldEnd.line, p.col)
}

export type PairOptions = {
  /** The context of a place: code, a string or a comment. */
  contextAt: (p: Pos) => Context
  /** The file's language now. */
  language: () => Language
}

export class PairAid implements TypingAid {
  /** Where the closers this aid put are now, while the caret stays on their line before them. */
  private pending: Pos[] = []
  private readonly options: PairOptions

  constructor(model: EditorModel, options: PairOptions) {
    this.options = options
    model.buffer.onChange((_from, _oldEnd, _newEnd, change) => {
      this.pending = this.pending.map((p) => mapPos(p, change)).filter((p): p is Pos => p !== null)
    })
    model.onUpdate(() => {
      const head = model.selection.head
      this.pending = this.pending.filter((p) => p.line === head.line && comparePos(p, head) >= 0)
    })
  }

  /** The closers waiting to be typed over (for tests). */
  get waiting(): readonly Pos[] {
    return this.pending
  }

  type(model: EditorModel, text: string): boolean {
    const selection = model.selection
    const head = selection.head
    const line = model.buffer.line(head.line)
    const next = line[head.col]
    if (isEmpty(selection) && CLOSERS.has(text) && next === text) {
      const at = this.pending.findIndex((p) => samePos(p, head))
      if (at >= 0) {
        this.pending.splice(at, 1)
        model.history.seal()
        model.setSelection(pos(head.line, head.col + 1))
        return true
      }
    }
    const close = PAIRS[text]
    if (!close || !this.pairs(text)) return false
    if (!isEmpty(selection)) {
      // An opener over a selection wraps it, which stays selected.
      const [a, b] = ordered(selection)
      const shift = (p: Pos) => (p.line === a.line ? pos(p.line, p.col + 1) : p)
      // Two inserts, the closer first: the selected text itself is not replaced.
      model.commandEdits(
        [
          { from: b, to: b, text: close },
          { from: a, to: a, text }
        ],
        { anchor: shift(selection.anchor), head: shift(selection.head) }
      )
      return true
    }
    const previous = line[head.col - 1]
    const context = this.options.contextAt(head)
    const expression = text === '{' && previous === '$' && this.options.language() === 'isml' && context !== 'comment'
    if (!expression) {
      if (context !== 'code') return false
      if (next !== undefined && !PAIR_BEFORE.test(next)) return false
      if (QUOTES.has(text) && previous !== undefined && WORD.test(previous)) return false
    } else if (next !== undefined && !PAIR_BEFORE.test(next) && next !== '"' && next !== "'") return false
    const inside = pos(head.line, head.col + 1)
    model.edit(head, head, text + close, 'insert', inside)
    this.pending.push(inside)
    return true
  }

  /** Whether an opener pairs in this language: no quote in a bundle, a backtick only in a script. */
  private pairs(text: string): boolean {
    const language = this.options.language()
    if (QUOTES.has(text) && language === 'properties') return false
    if (text === '`' && language !== 'javascript') return false
    return true
  }

  deleteBack(model: EditorModel): boolean {
    if (!isEmpty(model.selection)) return false
    const head = model.selection.head
    const line = model.buffer.line(head.line)
    const previous = line[head.col - 1]
    if (previous === undefined || PAIRS[previous] === undefined || line[head.col] !== PAIRS[previous]) return false
    if (QUOTES.has(previous)) {
      // A quote pair only when it is one the aid put, or the first quote opens a string (it is not inside one).
      const put = this.pending.some((p) => samePos(p, head))
      if (!put && this.options.contextAt(pos(head.line, head.col - 1)) !== 'code') return false
    }
    model.edit(pos(head.line, head.col - 1), pos(head.line, head.col + 1), '', 'delete')
    return true
  }

  enter(model: EditorModel): boolean {
    if (!isEmpty(model.selection)) return false
    const head = model.selection.head
    const line = model.buffer.line(head.line)
    const previous = line[head.col - 1]
    if (previous !== '(' && previous !== '[' && previous !== '{') return false
    if (line[head.col] !== PAIRS[previous]) return false
    const indent = /^[ \t]*/.exec(line)?.[0] ?? ''
    const eol = model.buffer.eol
    const inner = indent + model.indentUnit
    model.history.seal()
    model.edit(head, head, eol + inner + eol + indent, 'enter', pos(head.line + 1, inner.length))
    model.history.seal()
    return true
  }
}
