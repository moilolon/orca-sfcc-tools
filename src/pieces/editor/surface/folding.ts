// The ranges a text can fold, read with the engine's own lexer and ISML parser (which the frame
// loads): in a script, what stands between a `{` and its `}` or a `[` and its `]` (a block, an
// object, an array, a class's body, a `switch`'s cases, a pattern), each a punctuator token, so a
// bracket in a string, a regular expression, a template literal's text or a comment is none, and a
// comment of several lines; in a template, an element with its end tag (ISML and HTML alike,
// `<isscript>` and `<script>` too), an `<iscomment>` or `<!-- -->` of several lines, and the script
// inside an `<isscript>` or a `<script>` as in a script; an `.xml` is read as markup the same way.
// A `.properties` folds nothing. A script is lexed, not parsed: its brackets are the matching
// bracket's (commands/syntax.ts), at a fraction of a parse's cost on a dense script. Neither the
// lexer nor the parser throws, and both recover from broken text: a closer with no opener is
// skipped, and an opener never closed folds to the end of its script, so a broken file folds what
// they recovered.
//
// A range is the lines it hides when folded, `start + 1` to `end`, under its first line, which stays
// shown with a sign: a bracket or a tag hides up to the line before its closer, so `}` or `</div>`
// stays in view; a comment hides through its last line, unless code follows the comment there. A
// range that would hide no line (one written on one or two lines) is none, and one line opens one
// range at most, the widest. Read once typing pauses and the frame is idle (view.ts), never past
// `MAX_FOLDING_CHARACTERS`; a template's tree is the one the matching tag read, when it read the
// same text, and a whole script's tokens the ones it lexed (parsed.ts). Pure: no DOM, no Orca.
import { tokenize, type Token } from '../../engine/js/lexer'
import { walkTemplate } from '../../engine/isml/parser'
import type { Language } from '../highlight/language'
import { fits, lexedScript, MAX_READ_CHARACTERS, parsedTemplate } from './parsed'

/** Lines `start + 1` to `end` hidden under line `start` when folded; `end > start`. */
export type FoldRange = { readonly start: number; readonly end: number }

/**
 * A text longer than this is not read for folding, the bound of the matching bracket and tag
 * (`MAX_READ_CHARACTERS`): `folding.test.ts` holds a read at the bound under `BOUND_READ_MS`. Past
 * it, the ranges read before stay and follow the text by its changes (view.ts), with nothing said,
 * as the matching bracket says nothing past it: a file opened past it folds nothing.
 */
export const MAX_FOLDING_CHARACTERS = MAX_READ_CHARACTERS

/** The brackets that fold: each closer's opener. */
const OPENER_OF: Readonly<Record<string, string>> = { '}': '{', ']': '[' }

/** The offset each line starts at in `text`, the lines joined by their breaks (CR, LF or CRLF). */
function lineStarts(lines: readonly string[], text: string): number[] {
  const starts = new Array<number>(lines.length)
  let at = 0
  for (let i = 0; i < lines.length; i++) {
    starts[i] = at
    at += lines[i].length
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1
  }
  return starts
}

/** The line an offset is on. */
function lineOf(starts: readonly number[], offset: number): number {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low
}

/** Collects ranges, the widest per first line. */
class Collector {
  private readonly widest = new Map<number, number>()

  constructor(
    private readonly lines: readonly string[],
    private readonly starts: readonly number[]
  ) {}

  /** A range from the line of `open` to the line before the one `close` (a closer's offset) is on. */
  bracketed(open: number, close: number): void {
    this.add(lineOf(this.starts, open), lineOf(this.starts, close) - 1)
  }

  /** A comment from `start` to `end` (exclusive): through its last line, unless code follows it there. */
  comment(start: number, end: number): void {
    const first = lineOf(this.starts, start)
    const last = lineOf(this.starts, Math.max(start, end - 1))
    const rest = this.lines[last].slice(end - this.starts[last])
    this.add(first, rest.trim() === '' ? last : last - 1)
  }

  private add(start: number, end: number): void {
    if (end <= start) return
    if ((this.widest.get(start) ?? -1) < end) this.widest.set(start, end)
  }

  ranges(): FoldRange[] {
    return [...this.widest].map(([start, end]) => ({ start, end })).sort((a, b) => a.start - b.start)
  }
}

/** A script's ranges, from its tokens; `end` is where the script ends in the text. */
function scriptRanges(tokens: readonly Token[], collect: Collector, end: number): void {
  const open: Token[] = []
  for (const token of tokens) {
    if (token.type === 'comment') {
      if (token.value.startsWith('/*')) collect.comment(token.start, token.end)
      continue
    }
    if (token.type !== 'punctuator') continue
    if (token.value === '{' || token.value === '[') open.push(token)
    else if (OPENER_OF[token.value]) {
      // A closer with no opener of its kind is skipped; the openers it passes are never closed.
      let at = open.length - 1
      while (at >= 0 && open[at].value !== OPENER_OF[token.value]) at--
      if (at < 0) continue
      collect.bracketed(open[at].start, token.start)
      open.length = at
    }
  }
  // An opener never closed folds to the end of its script.
  for (const token of open) collect.bracketed(token.start, Math.max(token.start, end - 1))
}

/** A template's (or an XML file's) ranges. */
function markupRanges(text: string, collect: Collector): void {
  walkTemplate(parsedTemplate(text), (node) => {
    if (node.type === 'Element') {
      if (node.close) collect.bracketed(node.start, node.close.start)
      if (node.name === 'script' && node.close) scriptRanges(tokenize(text, node.openEnd, node.close.start).tokens, collect, node.close.start)
    } else if (node.type === 'IsScript') {
      if (node.close) collect.bracketed(node.start, node.close.start)
      scriptRanges(tokenize(text, node.codeStart, node.codeEnd).tokens, collect, node.codeEnd)
    } else if (node.type === 'IsComment' || node.type === 'Comment') collect.comment(node.start, node.end)
  })
}

/**
 * The ranges the lines of a text can fold, in the order of their first line; null when the text is
 * past `MAX_FOLDING_CHARACTERS` and not read. `text` gives the lines joined by their breaks as
 * written (the buffer's `text()`, the text the matching tag parsed), asked only within the bound.
 */
export function foldRanges(lines: readonly string[], language: Language, text: () => string = () => lines.join('\n')): FoldRange[] | null {
  if (!fits(lines, MAX_FOLDING_CHARACTERS)) return null
  if (language === 'properties' || lines.length < 3) return []
  const whole = text()
  if (whole.length > MAX_FOLDING_CHARACTERS) return null
  return read(lines, language, whole)
}

function read(lines: readonly string[], language: Language, text: string): FoldRange[] {
  const collect = new Collector(lines, lineStarts(lines, text))
  if (language === 'javascript') scriptRanges(lexedScript(text), collect, text.length)
  else markupRanges(text, collect)
  return collect.ranges()
}
