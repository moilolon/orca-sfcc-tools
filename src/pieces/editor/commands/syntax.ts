// The matching bracket and the matching tag at the caret, and whether lines are a template's
// script, read with the engine's own lexer and ISML parser (which the frame loads): a bracket is a
// punctuator token, so one inside a string, a regular expression, a template literal's text or a
// comment is never one. A script is read whole; a template's `${…}` and `<isscript>` each on its
// own (a bracket matches only within its own), and each `${` with its `}`. A tag is an element of
// the template with an end tag. Read at most once per version of the text and language, only when
// asked (dom.ts asks once typing pauses, when the frame is idle), and never past
// `MAX_SYNTAX_CHARACTERS`: a longer text is not joined, lexed or parsed (its size is counted line by
// line up to the bound), and there is no matching bracket or tag and no script, with nothing said.
// What needs no parse goes on: the occurrences (the lines drawn) and auto-close's test for a string
// or a comment (the highlighter's tokens of the line typed in). Pure: no DOM, no Orca.
import { tokenize, type Token } from '../../engine/js/lexer'
import { walkTemplate, type IsmlDocument } from '../../engine/isml/parser'
import { fits, lexedScript, MAX_READ_CHARACTERS, parsedTemplate } from '../surface/parsed'
import { pos, type Pos } from '../surface/buffer'
import type { EditorModel } from '../surface/model'
import type { Language } from '../highlight/language'

/**
 * A text longer than this is not read for brackets, tags or scripts: about 4,000 lines of 50
 * characters, read in tens of milliseconds. The bound folding keeps too (surface/parsed.ts).
 */
export const MAX_SYNTAX_CHARACTERS = MAX_READ_CHARACTERS

const OPENERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }
const CLOSER_OF: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }

type Bracket = { at: number; ch: string; part: number }
type Tag = { open: [number, number]; close: [number, number] }

/** A range of the text as two positions. */
export type Span = { from: Pos; to: Pos }

type Read = { version: number; language: Language; brackets: Bracket[]; byOffset: Map<number, number>; tags: Tag[]; scripts: [number, number][] }

/** The brackets of a part of the text: statements (an `<isscript>`), or an expression (a `${…}`). */
function bracketsOf(text: string, start: number, end: number, part: number, out: Bracket[], expression: boolean): void {
  bracketsIn(tokenize(text, start, end, expression).tokens, part, out)
}

function bracketsIn(tokens: readonly Token[], part: number, out: Bracket[]): void {
  for (const token of tokens) {
    if (token.type === 'punctuator' && (OPENERS[token.value] || CLOSER_OF[token.value])) out.push({ at: token.start, ch: token.value, part })
  }
}

function readTemplate(text: string, document: IsmlDocument, brackets: Bracket[], tags: Tag[], scripts: [number, number][]): void {
  let part = 0
  walkTemplate(document, (node) => {
    if (node.type === 'Expression') {
      part++
      // The `{` of `${` and its `}` are a pair too.
      brackets.push({ at: node.start + 1, ch: '{', part })
      bracketsOf(text, node.codeStart, node.codeEnd, part, brackets, true)
      if (node.closed && text[node.codeEnd] === '}') brackets.push({ at: node.codeEnd, ch: '}', part })
    } else if (node.type === 'IsScript') {
      part++
      bracketsOf(text, node.codeStart, node.codeEnd, part, brackets, false)
      scripts.push([node.codeStart, node.codeEnd])
    } else if (node.type === 'Element' && node.close && !node.selfClosing) {
      const nameAt = node.close.start + 2
      if (text.slice(node.close.start, nameAt) === '</' && text.slice(nameAt, nameAt + node.name.length).toLowerCase() === node.name) {
        tags.push({ open: [node.nameStart, node.nameEnd], close: [nameAt, nameAt + node.name.length] })
      }
    }
  })
  brackets.sort((a, b) => a.at - b.at)
}

export class SyntaxReader {
  private readonly model: EditorModel
  private readonly language: () => Language
  private read: Read | null = null
  /** Texts lexed or parsed so far: at most one per version of the text, none past the bound. */
  parses = 0

  constructor(model: EditorModel, language: () => Language) {
    this.model = model
    this.language = language
  }

  private current(): Read | null {
    const version = this.model.buffer.version
    const language = this.language()
    if (this.read?.version === version && this.read.language === language) return this.read
    const brackets: Bracket[] = []
    const tags: Tag[] = []
    const scripts: [number, number][] = []
    if ((language === 'javascript' || language === 'isml') && fits(this.model.buffer.lines, MAX_SYNTAX_CHARACTERS)) {
      const text = this.model.buffer.text()
      if (text.length <= MAX_SYNTAX_CHARACTERS) {
        this.parses++
        if (language === 'javascript') bracketsIn(lexedScript(text), 0, brackets)
        else readTemplate(text, parsedTemplate(text), brackets, tags, scripts)
      }
    }
    const byOffset = new Map<number, number>()
    brackets.forEach((bracket, index) => byOffset.set(bracket.at, index))
    this.read = { version, language, brackets, byOffset, tags, scripts }
    return this.read
  }

  private span(from: number, to: number): Span {
    const buffer = this.model.buffer
    return { from: buffer.posAt(from), to: buffer.posAt(to) }
  }

  /** The bracket just before `at` (else the one just after it) and the one it matches; null when neither has a match. */
  matchBracket(at: Pos): [Span, Span] | null {
    const read = this.current()
    if (!read || read.brackets.length === 0) return null
    const offset = this.model.buffer.offsetAt(at)
    for (const candidate of [offset - 1, offset]) {
      const index = read.byOffset.get(candidate)
      if (index === undefined) continue
      const other = this.partner(read.brackets, index)
      if (other === null) continue
      const a = read.brackets[index].at
      const b = read.brackets[other].at
      return [this.span(a, a + 1), this.span(b, b + 1)]
    }
    return null
  }

  /** The index of the bracket that matches the one at `index`, within its part; null when it is unmatched. */
  private partner(brackets: readonly Bracket[], index: number): number | null {
    const bracket = brackets[index]
    const forward = OPENERS[bracket.ch] !== undefined
    const stack: string[] = []
    for (let k = index + (forward ? 1 : -1); k >= 0 && k < brackets.length; k += forward ? 1 : -1) {
      const other = brackets[k]
      if (other.part !== bracket.part) continue
      const opens = forward ? OPENERS[other.ch] !== undefined : CLOSER_OF[other.ch] !== undefined
      if (opens) {
        stack.push(other.ch)
        continue
      }
      if (stack.length > 0) {
        stack.pop()
        continue
      }
      const fits = forward ? OPENERS[bracket.ch] === other.ch : CLOSER_OF[bracket.ch] === other.ch
      return fits ? k : null
    }
    return null
  }

  /** The names of the start and end tag when `at` is in either; null elsewhere. */
  matchTag(at: Pos): [Span, Span] | null {
    const read = this.current()
    if (!read || read.tags.length === 0) return null
    const offset = this.model.buffer.offsetAt(at)
    for (const tag of read.tags) {
      const inOpen = offset >= tag.open[0] && offset <= tag.open[1]
      const inClose = offset >= tag.close[0] && offset <= tag.close[1]
      if (inOpen || inClose) return [this.span(tag.open[0], tag.open[1]), this.span(tag.close[0], tag.close[1])]
    }
    return null
  }

  /** Whether lines `first..last` lie inside one `<isscript>` of a template. */
  inScript(first: number, last: number): boolean {
    const read = this.current()
    if (!read || read.scripts.length === 0) return false
    const buffer = this.model.buffer
    const from = buffer.offsetAt(pos(first, 0))
    const to = buffer.offsetAt(pos(last, buffer.line(last).length))
    return read.scripts.some(([start, end]) => start <= from && to <= end)
  }
}
