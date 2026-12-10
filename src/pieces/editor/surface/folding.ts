// The ranges a text can fold, read with the engine's own parsers (which the frame loads): in a
// script, a block, an object, an array, a class's body and a `switch`'s cases between their braces,
// and a comment of several lines; in a template, an element with its end tag (ISML and HTML alike,
// `<isscript>` and `<script>` too), an `<iscomment>` or `<!-- -->` of several lines, and the script
// inside an `<isscript>` or a `<script>` as in a script; an `.xml` is read as markup the same way.
// A `.properties` folds nothing. The parsers never throw and recover from broken text, so a broken
// file folds what they recovered.
//
// A range is the lines it hides when folded, `start + 1` to `end`, under its first line, which stays
// shown with a sign: a bracket or a tag hides up to the line before its closer, so `}` or `</div>`
// stays in view; a comment hides through its last line, unless code follows the comment there. A
// range that would hide no line (one written on one or two lines) is none, and one line opens one
// range at most, the widest. Read once per pause of typing (view.ts), never past
// `MAX_FOLDING_CHARACTERS`. Pure: no DOM, no Orca.
import { walk, type Comment, type Node } from '../../engine/js/ast'
import { parseScript } from '../../engine/js/parser'
import { parseTemplate, walkTemplate } from '../../engine/isml/parser'
import type { Language } from '../highlight/language'

/** Lines `start + 1` to `end` hidden under line `start` when folded; `end > start`. */
export type FoldRange = { readonly start: number; readonly end: number }

/**
 * A text longer than this is not read for folding: about 10,000 lines of 50 characters, parsed in
 * tens of milliseconds once typing pauses. A longer one folds nothing, with nothing said.
 */
export const MAX_FOLDING_CHARACTERS = 500_000

/** Script nodes that fold between their brackets. */
const BRACKETED: ReadonlySet<string> = new Set(['BlockStatement', 'ObjectExpression', 'ArrayExpression', 'ClassBody', 'SwitchStatement', 'ObjectPattern', 'ArrayPattern'])

/** The offset each line starts at, for a text whose lines are joined by one character. */
function lineStarts(lines: readonly string[]): number[] {
  const starts = new Array<number>(lines.length)
  let at = 0
  for (let i = 0; i < lines.length; i++) {
    starts[i] = at
    at += lines[i].length + 1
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

/** A script's ranges, from `start` to `end` of the text. */
function scriptRanges(text: string, collect: Collector, start = 0, end = text.length): void {
  const parsed = parseScript(text, { start, end })
  walk(parsed.program, (node: Node) => {
    // A closer the parser supplied (a missing `}`) is not in the text: such a node folds to its end.
    if (BRACKETED.has(node.type) && node.end > node.start) collect.bracketed(node.start, node.end - 1)
  })
  for (const comment of parsed.comments as Comment[]) if (comment.kind !== 'line') collect.comment(comment.start, comment.end)
}

/** A template's (or an XML file's) ranges. */
function markupRanges(text: string, collect: Collector): void {
  const { document } = parseTemplate(text)
  walkTemplate(document, (node) => {
    if (node.type === 'Element') {
      if (node.close) collect.bracketed(node.start, node.close.start)
      if (node.name === 'script' && node.close) scriptRanges(text, collect, node.openEnd, node.close.start)
    } else if (node.type === 'IsScript') {
      if (node.close) collect.bracketed(node.start, node.close.start)
      scriptRanges(text, collect, node.codeStart, node.codeEnd)
    } else if (node.type === 'IsComment' || node.type === 'Comment') collect.comment(node.start, node.end)
  })
}

/** Whether the lines with their breaks fit in `bound` characters, counted only up to it. */
function fits(lines: readonly string[], bound: number): boolean {
  let n = 0
  for (let i = 0; i < lines.length; i++) {
    n += lines[i].length + 1
    if (n > bound + 1) return false
  }
  return true
}

/** The ranges the lines of a text can fold, in the order of their first line. */
export function foldRanges(lines: readonly string[], language: Language): FoldRange[] {
  if (language === 'properties' || lines.length < 3 || !fits(lines, MAX_FOLDING_CHARACTERS)) return []
  const text = lines.join('\n')
  const collect = new Collector(lines, lineStarts(lines))
  if (language === 'javascript') scriptRanges(text, collect)
  else markupRanges(text, collect)
  return collect.ranges()
}
