// The JavaScript lexer. It never throws: what it cannot read becomes an `invalid` token or a
// token cut short, with a problem. A `/` is scanned as a punctuator; the parser, which knows when
// an expression may start, asks for `rescanRegex` there, and for `rescanTemplate` when a `}`
// closes a `${…}` of a template. `tokenize` reads a whole text without a parser (for folding and
// the matching bracket), and the highlighter a line at a time, both choosing regex or division
// with `SlashReader`, from the tokens before. Pure: no Node, no Orca.
import type { Comment, Problem, ProblemCode } from './ast'
import { countWork } from '../work'

export type TokenType =
  | 'identifier'
  | 'keyword'
  | 'punctuator'
  | 'number'
  | 'string'
  /** A chunk of a template literal: `` `…` ``, `` `…${ ``, `` }…${ `` or `` }…` ``. */
  | 'template'
  | 'regex'
  | 'invalid'
  | 'eof'
  /** Only from `tokenize`: a comment. */
  | 'comment'

export interface Token {
  type: TokenType
  /** Identifiers, keywords, punctuators: their text. Strings: the decoded value. Numbers: the text. */
  value: string
  start: number
  end: number
  /** A line break sits between the previous token and this one. */
  newlineBefore: boolean
  /** The last JSDoc comment among the comments right before this token. */
  doc?: Comment
  /** Template chunks: whether it opens with a backtick, whether it closes with one. */
  templateHead?: boolean
  templateTail?: boolean
  /** Template chunks: the text with escapes decoded. */
  cooked?: string
  /** Regex tokens: pattern and flags. */
  regex?: { pattern: string; flags: string }
}

/** Reserved words that never name a binding. `let`, `of`, `get`, `set`, `static`, `each`, `yield` and `async` stay identifiers. */
export const KEYWORDS: ReadonlySet<string> = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in',
  'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
  'var', 'void', 'while', 'with'
])

// Punctuators, longest first within each starting character.
const PUNCTUATORS = [
  '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=',
  '&=', '|=', '^=', '<<', '>>', '**',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!',
  '~', '?', ':', '=', '.', '@', '#'
]
const PUNCTUATORS_BY_CHAR = new Map<number, string[]>()
for (const p of PUNCTUATORS) {
  const list = PUNCTUATORS_BY_CHAR.get(p.charCodeAt(0)) ?? []
  list.push(p)
  PUNCTUATORS_BY_CHAR.set(p.charCodeAt(0), list)
}

const ID_START = /[\p{ID_Start}$_]/u
const ID_CONTINUE = /[\p{ID_Continue}$_\u200c\u200d]/u
const SPACE = /[\p{Zs}\ufeff]/u

const isLineBreak = (c: number) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029
const isDigit = (c: number) => c >= 48 && c <= 57
// After digits, what may continue a number: `.`, `_`, a letter (`e`, `x`, `n`, or a mistake), `$`, `\`, or beyond ASCII.
const isNumberPart = (c: number) => c === 46 || c === 95 || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 92 || c > 127
function isIdStart(c: number, text: string, at: number): boolean {
  if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95) return true
  if (c < 128) return false
  return ID_START.test(String.fromCodePoint(text.codePointAt(at) ?? c))
}
function isIdPart(c: number, text: string, at: number): boolean {
  if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || isDigit(c) || c === 36 || c === 95) return true
  if (c < 128) return false
  return ID_CONTINUE.test(String.fromCodePoint(text.codePointAt(at) ?? c))
}

/** The text of a template between two offsets, as the language reads it: a CR or CRLF is an LF. */
function raw(text: string, from: number, to: number): string {
  const chunk = text.slice(from, to)
  return chunk.indexOf('\r') === -1 ? chunk : chunk.replace(/\r\n?/g, '\n')
}

/** Reads tokens of `text` between `start` and `end`, collecting comments and problems. */
export class Lexer {
  readonly text: string
  readonly end: number
  pos: number
  readonly comments: Comment[]
  readonly problems: Problem[]
  private commentsEnd = -1
  /** The characters read (../work.ts): every token with the trivia before it, every rescan. */
  scanned = 0

  constructor(text: string, start = 0, end = text.length, comments: Comment[] = [], problems: Problem[] = []) {
    this.text = text
    this.end = Math.min(end, text.length)
    this.pos = start
    this.comments = comments
    this.problems = problems
    // A shebang line at the very start of a file.
    if (start === 0 && text.startsWith('#!')) {
      while (this.pos < this.end && !isLineBreak(text.charCodeAt(this.pos))) this.pos++
    }
  }

  /** Records a problem, unless one of the last few already sits at `start`: a rescan or a cascade never repeats it. */
  report(code: ProblemCode, start: number, end: number, detail?: string): boolean {
    for (let i = this.problems.length - 1; i >= 0 && i >= this.problems.length - 4; i--) {
      if (this.problems[i].start === start) return false
    }
    this.problems.push(detail === undefined ? { code, start, end } : { code, start, end, detail })
    return true
  }

  // What the last `skipTrivia` crossed: a line break, and the last JSDoc comment.
  private triviaNewline = false
  private triviaDoc: Comment | undefined = undefined

  /** Skips spaces, line breaks and comments, noting whether a line break was crossed and the last JSDoc. */
  private skipTrivia(): void {
    const { text, end } = this
    let newline = false
    let doc: Comment | undefined
    while (this.pos < end) {
      const c = text.charCodeAt(this.pos)
      if (c === 32 || c === 9 || c === 11 || c === 12 || c === 0xa0) {
        this.pos++
      } else if (isLineBreak(c)) {
        newline = true
        this.pos++
      } else if (c === 47 /* / */ && this.pos + 1 < end && text.charCodeAt(this.pos + 1) === 47) {
        const start = this.pos
        this.pos += 2
        while (this.pos < end && !isLineBreak(text.charCodeAt(this.pos))) this.pos++
        this.addComment({ kind: 'line', start, end: this.pos, text: text.slice(start + 2, this.pos) })
      } else if (c === 47 && this.pos + 1 < end && text.charCodeAt(this.pos + 1) === 42 /* * */) {
        const start = this.pos
        // Searched only up to `end`: a slice (one `${…}` of a template) never reads past itself.
        let close = -1
        for (let p = this.pos + 2; p + 1 < end; p++) {
          if (text.charCodeAt(p) === 42 && text.charCodeAt(p + 1) === 47) {
            close = p
            break
          }
        }
        let bodyEnd: number
        if (close === -1) {
          this.report('unterminated_comment', start, end)
          bodyEnd = end
          this.pos = end
        } else {
          bodyEnd = close
          this.pos = close + 2
        }
        const body = text.slice(start + 2, bodyEnd)
        if (/[\n\r\u2028\u2029]/.test(body)) newline = true
        const isDoc = body.startsWith('*') && body !== '*' && !body.startsWith('**')
        const comment: Comment = { kind: isDoc ? 'doc' : 'block', start, end: this.pos, text: isDoc ? body.slice(1) : body }
        this.addComment(comment)
        if (isDoc) doc = comment
      } else if (c > 127 && SPACE.test(text[this.pos])) {
        this.pos++
      } else {
        break
      }
    }
    this.triviaNewline = newline
    this.triviaDoc = doc
  }

  private addComment(comment: Comment): void {
    if (comment.start < this.commentsEnd) return
    this.commentsEnd = comment.end
    this.comments.push(comment)
  }

  /** The next token; `/` and `/=` come as punctuators. */
  next(): Token {
    const from = this.pos
    this.skipTrivia()
    const token = this.scanToken()
    this.scanned += this.pos - from + 1
    token.newlineBefore = this.triviaNewline
    token.doc = this.triviaDoc
    return token
  }

  private make(type: TokenType, value: string, start: number): Token {
    // Every field is present from the start, so all tokens share one shape.
    return {
      type,
      value,
      start,
      end: this.pos,
      newlineBefore: false,
      doc: undefined,
      templateHead: undefined,
      templateTail: undefined,
      cooked: undefined,
      regex: undefined
    }
  }

  private scanToken(): Token {
    const { text, end } = this
    const start = this.pos
    if (start >= end) return this.make('eof', '', start)
    const c = text.charCodeAt(start)
    if (isIdStart(c, text, start) || c === 92 /* \ */) return this.scanIdentifier()
    if (isDigit(c) || (c === 46 && start + 1 < end && isDigit(text.charCodeAt(start + 1)))) return this.scanNumber()
    if (c === 34 || c === 39) return this.scanString(c)
    if (c === 96) return this.scanTemplate(start, true)
    const candidates = PUNCTUATORS_BY_CHAR.get(c)
    if (candidates) {
      for (const p of candidates) {
        if (p.length > 1 && (start + p.length > end || !text.startsWith(p, start))) continue
        // `?.` followed by a digit is `?` then a number (`a ?.5 : b`).
        if (p === '?.' && start + 2 < end && isDigit(text.charCodeAt(start + 2))) continue
        this.pos = start + p.length
        return this.make('punctuator', p, start)
      }
    }
    // Anything else: one character (a whole surrogate pair) the language has no use for.
    this.pos = start + (c >= 0xd800 && c <= 0xdbff && start + 1 < end ? 2 : 1)
    this.report('invalid_character', start, this.pos)
    return this.make('invalid', text.slice(start, this.pos), start)
  }

  private scanIdentifier(): Token {
    const { text, end } = this
    const start = this.pos
    let escaped = false
    while (this.pos < end) {
      const c = text.charCodeAt(this.pos)
      if (c === 92 /* \ */) {
        // `\uXXXX` or `\u{…}` inside a name.
        const m = /^\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})/.exec(text.slice(this.pos, Math.min(end, this.pos + 12)))
        if (!m) {
          if (this.pos === start) {
            this.pos++
            this.report('invalid_character', start, this.pos)
            return this.make('invalid', '\\', start)
          }
          break
        }
        escaped = true
        this.pos += m[0].length
      } else if (this.pos === start ? isIdStart(c, text, this.pos) : isIdPart(c, text, this.pos)) {
        this.pos += c >= 0xd800 && c <= 0xdbff ? 2 : 1
      } else {
        break
      }
    }
    let value = text.slice(start, this.pos)
    if (escaped) {
      value = value.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (_, braced: string | undefined, four: string | undefined) => {
        const code = parseInt(braced ?? four ?? '0', 16)
        return code <= 0x10ffff ? String.fromCodePoint(code) : ''
      })
      return this.make('identifier', value, start)
    }
    return this.make(KEYWORDS.has(value) ? 'keyword' : 'identifier', value, start)
  }

  private scanNumber(): Token {
    const { text, end } = this
    const start = this.pos
    // The common case first: plain digits, ending on something that is not part of a number.
    let p = start
    while (p < end && isDigit(text.charCodeAt(p))) p++
    if (p > start && (p >= end || !isNumberPart(text.charCodeAt(p)))) {
      this.pos = p
      return this.make('number', text.slice(start, p), start)
    }
    const rest = text.slice(start, Math.min(end, start + 400))
    const m =
      /^0[xX][0-9a-fA-F_]*n?/.exec(rest) ??
      /^0[oO][0-7_]*n?/.exec(rest) ??
      /^0[bB][01_]*n?/.exec(rest) ??
      /^(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?[\d_]*)?n?/.exec(rest)
    this.pos = start + (m ? m[0].length : 1)
    // A number may not run straight into a name (`3in`, `0x`).
    const raw = text.slice(start, this.pos)
    let bad = /^0[xXoObB]n?$/.test(raw) || /[eE][+-]?n?$/.test(raw)
    if (this.pos < end && isIdStart(text.charCodeAt(this.pos), text, this.pos)) {
      while (this.pos < end && isIdPart(text.charCodeAt(this.pos), text, this.pos)) this.pos++
      bad = true
    }
    if (bad) this.report('invalid_number', start, this.pos)
    return this.make('number', text.slice(start, this.pos), start)
  }

  /** Decodes one escape at `this.pos` (on the backslash); returns its text and moves past it. */
  private readEscape(): string {
    const { text, end } = this
    this.pos++ // the backslash
    if (this.pos >= end) return ''
    const c = text[this.pos]
    this.pos++
    switch (c) {
      case 'n': return '\n'
      case 't': return '\t'
      case 'r': return '\r'
      case 'b': return '\b'
      case 'f': return '\f'
      case 'v': return '\v'
      case '0':
        if (this.pos < end && isDigit(text.charCodeAt(this.pos))) break
        return '\0'
      case '\r':
        if (this.pos < end && text[this.pos] === '\n') this.pos++
        return ''
      case '\n':
      case '\u2028':
      case '\u2029':
        return ''
      case 'x': {
        const m = /^[0-9a-fA-F]{2}/.exec(text.slice(this.pos, this.pos + 2))
        if (m) {
          this.pos += 2
          return String.fromCharCode(parseInt(m[0], 16))
        }
        return 'x'
      }
      case 'u': {
        const m = /^(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]{1,6}\})/.exec(text.slice(this.pos, this.pos + 8))
        if (m) {
          this.pos += m[0].length
          const code = parseInt(m[0].replace(/[{}]/g, ''), 16)
          return code <= 0x10ffff ? String.fromCodePoint(code) : ''
        }
        return 'u'
      }
    }
    if (c >= '0' && c <= '7') {
      // A legacy octal escape.
      let digits = c
      while (digits.length < 3 && this.pos < end && text[this.pos] >= '0' && text[this.pos] <= '7') digits += text[this.pos++]
      return String.fromCharCode(parseInt(digits, 8) & 0xff)
    }
    return c
  }

  private scanString(quote: number): Token {
    const { text, end } = this
    const start = this.pos
    this.pos++
    let value = ''
    let chunk = this.pos
    for (;;) {
      if (this.pos >= end) {
        value += text.slice(chunk, this.pos)
        this.report('unterminated_string', start, this.pos)
        break
      }
      const c = text.charCodeAt(this.pos)
      if (c === quote) {
        value += text.slice(chunk, this.pos)
        this.pos++
        break
      }
      if (c === 10 || c === 13) {
        value += text.slice(chunk, this.pos)
        this.report('unterminated_string', start, this.pos)
        break
      }
      if (c === 92) {
        value += text.slice(chunk, this.pos)
        value += this.readEscape()
        chunk = this.pos
        continue
      }
      this.pos++
    }
    return this.make('string', value, start)
  }

  /** A template chunk from `start` (on a backtick when `head`, else on the `}` that closes a substitution). */
  private scanTemplate(start: number, head: boolean): Token {
    const { text, end } = this
    this.pos = start + 1
    let cooked = ''
    let chunk = this.pos
    let tail = false
    for (;;) {
      if (this.pos >= end) {
        cooked += raw(text, chunk, this.pos)
        this.report('unterminated_template', start, this.pos)
        tail = true
        break
      }
      const c = text.charCodeAt(this.pos)
      if (c === 96) {
        cooked += raw(text, chunk, this.pos)
        this.pos++
        tail = true
        break
      }
      if (c === 36 && this.pos + 1 < end && text.charCodeAt(this.pos + 1) === 123) {
        cooked += raw(text, chunk, this.pos)
        this.pos += 2
        break
      }
      if (c === 92) {
        cooked += raw(text, chunk, this.pos)
        cooked += this.readEscape()
        chunk = this.pos
        continue
      }
      this.pos++
    }
    const token = this.make('template', text.slice(start, this.pos), start)
    token.templateHead = head
    token.templateTail = tail
    token.cooked = cooked
    return token
  }

  /** Reads the `/` or `/=` token `token` again as a regular expression literal. */
  rescanRegex(token: Token): Token {
    const { text, end } = this
    const start = token.start
    this.pos = start + 1
    let inClass = false
    let closed = false
    while (this.pos < end) {
      const c = text.charCodeAt(this.pos)
      if (isLineBreak(c)) break
      if (c === 92) {
        this.pos += 2
        continue
      }
      if (c === 91) inClass = true
      else if (c === 93) inClass = false
      else if (c === 47 && !inClass) {
        closed = true
        break
      }
      this.pos++
    }
    if (this.pos > end) this.pos = end
    const pattern = text.slice(start + 1, this.pos)
    if (closed) this.pos++
    else this.report('unterminated_regex', start, this.pos)
    const flagsStart = this.pos
    while (this.pos < end && isIdPart(text.charCodeAt(this.pos), text, this.pos)) this.pos++
    const flags = text.slice(flagsStart, this.pos)
    const result = this.make('regex', text.slice(start, this.pos), start)
    result.newlineBefore = token.newlineBefore
    if (token.doc) result.doc = token.doc
    result.regex = { pattern, flags }
    this.scanned += this.pos - start
    return result
  }

  /** Reads the `}` token `token` again as the continuation of a template after a substitution. */
  rescanTemplate(token: Token): Token {
    const result = this.scanTemplate(token.start, false)
    result.newlineBefore = token.newlineBefore
    this.scanned += this.pos - token.start
    return result
  }
}

// Keywords that are values: a `/` after them divides.
const VALUE_KEYWORDS = new Set(['this', 'super', 'null', 'true', 'false'])
// Keywords whose `(…)` is a statement's head: a statement follows its `)`.
const HEAD_KEYWORDS = new Set(['if', 'while', 'for', 'with'])
// Keywords a statement follows (a `{` after them opens a block).
const BEFORE_STATEMENT = new Set(['else', 'do', 'try', 'finally'])
// Keywords an expression follows (a `{` after them opens an object).
const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'case', 'in', 'instanceof', 'new', 'delete', 'void', 'throw', 'extends'])

/** Whether a statement starts at a place: `yes`, `no` (an expression does) or `unknown`. */
export type StatementStart = 'yes' | 'no' | 'unknown'

/**
 * What an open brace is: `block` holds statements and a statement follows it (a block, a function
 * declaration's body); `body` holds statements and an operator follows it (a function expression's
 * body, an arrow's); `object` an object literal; `template` a template literal's `${`; `unknown`
 * when the tokens before it cannot tell.
 */
type BraceKind = 'block' | 'body' | 'object' | 'template' | 'unknown'
/** What an open `(` or `[` is: a statement's head, a function's parameters, a `catch`'s, or anything else. */
type ParenKind = 'head' | 'params' | 'catch' | 'other'
/** An open `(` or `[`: its kind, for parameters whether its function stood where a statement starts, and the braces open around it. */
type Paren = { kind: ParenKind; fn: StatementStart; braces: number }

/**
 * Tells, token by token without a parser, whether a `/` starts a regular expression or divides.
 * A `/` is a regex where an operand may start (after an operator, an opening bracket, a keyword
 * such as `return`, or at the start) and a division after a value; a statement follows the `)`
 * closing the head of `if`, `while`, `for` (`for each`) or `with`, and the `}` closing a block or a
 * function declaration's body, so a `/` there is a regex too, where the `)` of a call or a grouping
 * and the `}` of an object literal or a function expression are followed by a division. A brace is
 * told from what stands before it: a block where a statement starts (after `;`, `{` of a block,
 * the `}` of another, the `)` of a head, `else`, `do`, `try`, `finally`), an object where an
 * expression does (after an operator, `(`, `,`, `=`, `return`), a function's body by how its
 * `function` stood. Where those tokens cannot tell (after a `:`, which may be a label's, a case's
 * or a property's; after a name, as in a method; a brace whose opener the reader did not see), a
 * `/` after its `}` divides, as it always did: a regex read as a division is the lesser fault and
 * the rarer shape. Two explicit stacks, one step per token: no recursion, linear in the text.
 */
export class SlashReader {
  private readonly braces: BraceKind[] = []
  private readonly parens: Paren[] = []
  private previous: Token | null = null
  private beforePrevious: Token | null = null
  /** A `function` keyword seen and its `(` not yet: whether it stood where a statement starts. */
  private pendingFunction: StatementStart | null = null
  /** The `)` of a function's parameters was the token before: whether that function stood where a statement starts. */
  private bodyNext: StatementStart | null = null
  /** What the previous token closed, when it was a `)` or a `}` that tells. */
  private closed: 'head' | 'params' | 'catch' | 'statement' | 'value' | null = null
  private readonly startSlash: boolean
  private readonly startStatement: StatementStart

  /**
   * `slash`: whether a `/` at the start is a regex; `statement`: whether a statement starts there
   * (`unknown` for a part of a text whose start the reader cannot see, such as one line).
   */
  constructor(start: { slash?: boolean; statement?: StatementStart } = {}) {
    this.startSlash = start.slash ?? true
    this.startStatement = start.statement ?? 'yes'
  }

  /** Whether a `/` or `/=` coming next starts a regular expression. */
  regexNext(): boolean {
    const previous = this.previous
    if (previous === null) return this.startSlash
    switch (previous.type) {
      case 'identifier':
      case 'number':
      case 'string':
      case 'regex':
        return false
      case 'template':
        return !previous.templateTail
      case 'keyword':
        return !VALUE_KEYWORDS.has(previous.value)
      case 'punctuator':
        if (previous.value === ')') return this.closed === 'head'
        if (previous.value === '}') return this.closed === 'statement'
        return previous.value !== ']' && previous.value !== '++' && previous.value !== '--'
      default:
        return true
    }
  }

  /** Whether the innermost open brace is a template's `${`: a `}` coming next continues the template. */
  inTemplate(): boolean {
    return this.braces.length > 0 && this.braces[this.braces.length - 1] === 'template'
  }

  /** Takes in the next token (never a comment); a template token that ends in `${` opens a template brace. */
  take(token: Token): void {
    const bodyNext = this.bodyNext
    this.bodyNext = null
    let closed: SlashReader['closed'] = null
    if (token.type === 'punctuator') {
      switch (token.value) {
        case '{':
          this.pendingFunction = null
          this.braces.push(
            bodyNext !== null
              ? braceOfBody(bodyNext)
              : this.previous?.type === 'punctuator' && this.previous.value === '=>'
                ? 'body'
                : braceAt(this.statementStart(token))
          )
          break
        case '}': {
          const kind = this.braces.pop()
          this.closeParensInside()
          closed = kind === 'block' ? 'statement' : kind === 'body' || kind === 'object' ? 'value' : null
          break
        }
        case '(':
        case '[': {
          let kind: ParenKind = 'other'
          let fn: StatementStart = 'unknown'
          const previous = this.previous
          if (token.value === '(') {
            if (this.pendingFunction !== null) {
              kind = 'params'
              fn = this.pendingFunction
            } else if (previous?.type === 'keyword' && !this.keywordIsName()) {
              if (HEAD_KEYWORDS.has(previous.value)) kind = 'head'
              else if (previous.value === 'catch') kind = 'catch'
            }
            else if (previous?.type === 'identifier' && previous.value === 'each' && this.beforePrevious?.type === 'keyword' && this.beforePrevious.value === 'for') kind = 'head'
          }
          this.pendingFunction = null
          this.parens.push({ kind, fn, braces: this.braces.length })
          break
        }
        case ')':
        case ']': {
          const top = this.parens[this.parens.length - 1]
          // Only a `(` or `[` opened inside the innermost brace closes here.
          if (top && top.braces === this.braces.length) {
            this.parens.pop()
            if (token.value === ')' && top.kind !== 'other') {
              closed = top.kind
              if (top.kind === 'params') this.bodyNext = top.fn
            }
          }
          break
        }
        case ';':
          this.pendingFunction = null
          break
      }
    } else if (token.type === 'keyword' && token.value === 'function') {
      this.pendingFunction = this.statementStart(token)
    } else if (token.type === 'template' && !token.templateTail) {
      this.braces.push('template')
    }
    this.closed = closed
    this.beforePrevious = this.previous
    this.previous = token
  }

  /** Takes in a `}` read again as a template's continuation: it closes the `${`, and opens another when it ends in `${`. */
  takeContinuation(token: Token): void {
    this.braces.pop()
    this.closeParensInside()
    if (!token.templateTail) this.braces.push('template')
    this.bodyNext = null
    this.pendingFunction = null
    this.closed = null
    this.beforePrevious = this.previous
    this.previous = token
  }

  /**
   * Whether the previous token, a keyword, is a name: a property's after `.` or `?.`
   * (`o.for(1) / 2`), or a method's directly inside an object literal (`{ for(a) {} }`), so its
   * `(` is no statement's head.
   */
  private keywordIsName(): boolean {
    const before = this.beforePrevious
    if (before?.type === 'punctuator' && (before.value === '.' || before.value === '?.')) return true
    const top = this.parens[this.parens.length - 1]
    const insideBrace = !top || top.braces < this.braces.length
    return insideBrace && this.braces[this.braces.length - 1] === 'object'
  }

  /** A `(` or `[` left open inside a brace that closed closes with it. */
  private closeParensInside(): void {
    while (this.parens.length > 0 && this.parens[this.parens.length - 1].braces > this.braces.length) this.parens.pop()
  }

  /** Whether a statement starts at `token`, from the tokens before it. */
  private statementStart(token: Token): StatementStart {
    const previous = this.previous
    if (previous === null) return this.startStatement
    switch (previous.type) {
      case 'punctuator':
        switch (previous.value) {
          case ';': {
            // Inside a `for (…;…)` an expression follows a `;`.
            const top = this.parens[this.parens.length - 1]
            return top && top.braces === this.braces.length ? 'no' : 'yes'
          }
          case '{': {
            const kind = this.braces[this.braces.length - 1]
            return kind === 'block' || kind === 'body' ? 'yes' : kind === 'unknown' || kind === undefined ? 'unknown' : 'no'
          }
          case '}':
            return this.closed === 'statement' ? 'yes' : 'unknown'
          case ')':
            return this.closed === 'head' || this.closed === 'catch' ? 'yes' : 'unknown'
          case ':':
          case '=>':
            return 'unknown'
          default:
            return 'no'
        }
      case 'keyword':
        if (BEFORE_STATEMENT.has(previous.value)) return 'yes'
        // `return` and a line break: the return ends there.
        if (previous.value === 'return' && token.newlineBefore) return 'unknown'
        return BEFORE_EXPRESSION.has(previous.value) ? 'no' : 'unknown'
      case 'template':
        return previous.templateTail ? 'unknown' : 'no'
      default:
        return 'unknown'
    }
  }
}

function braceAt(start: StatementStart): BraceKind {
  return start === 'yes' ? 'block' : start === 'no' ? 'object' : 'unknown'
}

function braceOfBody(fn: StatementStart): BraceKind {
  return fn === 'yes' ? 'block' : fn === 'no' ? 'body' : 'unknown'
}

/**
 * Every token of `text`, comments included, in order, without a parser: for folding and the
 * matching bracket. A `/` is a regex or a division as `SlashReader` tells. `expression`: the text
 * is an expression (an ISML `${…}`), not statements.
 */
export function tokenize(text: string, start = 0, end = text.length, expression = false): { tokens: Token[]; problems: Problem[] } {
  const comments: Comment[] = []
  const problems: Problem[] = []
  const lexer = new Lexer(text, start, end, comments, problems)
  const tokens: Token[] = []
  const reader = new SlashReader({ slash: true, statement: expression ? 'no' : 'yes' })
  for (let guard = 0; guard <= text.length + 1; guard++) {
    let token = lexer.next()
    if (token.type === 'eof') break
    if (token.type === 'punctuator' && (token.value === '/' || token.value === '/=') && reader.regexNext()) {
      token = lexer.rescanRegex(token)
      reader.take(token)
    } else if (token.type === 'punctuator' && token.value === '}' && reader.inTemplate()) {
      token = lexer.rescanTemplate(token)
      reader.takeContinuation(token)
    } else {
      reader.take(token)
    }
    tokens.push(token)
  }
  countWork(lexer.scanned)
  if (comments.length === 0) return { tokens, problems }
  // Merge the comments in, by position.
  const merged: Token[] = []
  let i = 0
  for (const comment of comments) {
    while (i < tokens.length && tokens[i].start < comment.start) merged.push(tokens[i++])
    merged.push({ type: 'comment', value: text.slice(comment.start, comment.end), start: comment.start, end: comment.end, newlineBefore: false })
  }
  while (i < tokens.length) merged.push(tokens[i++])
  return { tokens: merged, problems }
}
