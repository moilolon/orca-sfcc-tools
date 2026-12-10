// What the frame's two readers of a whole text share: the bound past which neither reads it, the
// template parsed last and the script lexed last. The matching bracket and tag (commands/syntax.ts)
// and the ranges that fold (folding.ts) both read a template with the engine's ISML parser and a
// script with its lexer, each once per version of the text; whichever reads a text first parses or
// lexes it, and the other takes that when it reads the same text, so a text is read once per
// version for both. Pure: no DOM, no Orca.
import { parseTemplate, type IsmlDocument } from '../../engine/isml/parser'
import { tokenize, type Token } from '../../engine/js/lexer'

/**
 * A text longer than this is not read whole in the frame (brackets, tags, scripts, the ranges that
 * fold): about 4,000 lines of 50 characters, read only once typing pauses and the frame is idle.
 * `folding.test.ts` holds the ranges of a dense script and of a template at the bound to
 * `BOUND_READ_MS` (150 ms) by the best of up to three rounds; the least of nine reads, on a machine
 * loaded to the full, was 18 to 31 ms for the script and 13 to 20 ms for the template.
 */
export const MAX_READ_CHARACTERS = 200_000

/** Whether the lines with their breaks fit in `bound` characters, counted only up to it. */
export function fits(lines: readonly string[], bound: number): boolean {
  let n = 0
  for (let i = 0; i < lines.length; i++) {
    n += lines[i].length + 1
    if (n > bound + 1) return false
  }
  return true
}

let last: { text: string; document: IsmlDocument } | null = null

/** Templates parsed so far: once per text, whoever asks. */
export const templateParses = { count: 0 }

/** The template `text` parses into: the tree read last when it was of this very text. */
export function parsedTemplate(text: string): IsmlDocument {
  if (last && last.text === text) return last.document
  templateParses.count++
  const document = parseTemplate(text).document
  last = { text, document }
  return document
}

let lexed: { text: string; tokens: Token[] } | null = null

/** Scripts lexed whole so far: once per text, whoever asks. */
export const scriptLexes = { count: 0 }

/** The tokens of the whole script `text`, comments included: those lexed last when they were of this very text. */
export function lexedScript(text: string): Token[] {
  if (lexed && lexed.text === text) return lexed.tokens
  scriptLexes.count++
  const tokens = tokenize(text).tokens
  lexed = { text, tokens }
  return tokens
}
