// The description of a `dw.*` class or member as `b2c docs read` gives it (Markdown: links to other
// pages, lists, inline code, fenced code, a signature repeated over its description, admonitions,
// tables) read into a list of blocks of plain text and code runs, which the pop-ups draw with
// `textContent`: nothing here ever becomes markup. A link is kept by its words only (its address
// is dropped), emphasis markers and escapes go, and the first list item of a member's section, the
// signature the hover already shows over it, is not repeated. A text cut short (in a link, in code)
// keeps what it has. The whole text is read first; then `cutAtBlock` ends a hover's at a block's end
// within its bounds, and `firstBlock` keeps a completion item's first block (`cutBlocks` cuts inside
// a block that alone is too long).
//
// It runs in the editor frame's thread, so whatever it is given it reads in time linear in its
// length and never throws: each line is read in two passes with no recursion and no rescan (the
// first matches every code span, bracket and parenthesis with stacks, the second writes the runs),
// brackets nested deeper than `MAX_NESTING` are text, and no regular expression can backtrack over
// a line. `readerSteps()` counts its work for the tests (markdown-limits.test.ts). Pure and with no
// imports: the editor's frame loads it.

/** A piece of a block's text: code (`inline code`, a fenced block's line) or plain words. */
export type Run = { text: string; code: boolean }

/** A paragraph, a list item, or a block of code. */
export type Block = { kind: 'paragraph' | 'item' | 'code'; runs: Run[] }

/** How deep brackets and parentheses are matched; deeper ones are read as text. */
export const MAX_NESTING = 32

let steps = 0
/** The characters the reader has visited since the module loaded: a test's measure of its work. */
export const readerSteps = (): number => steps

const FENCE = /^(\s*)(`{3,}|~{3,})/
const RULE = /^\s*(\*{3,}|-{3,}|_{3,})\s*$/
const DEFINITION = /^\s*(?:[-*+]\s+)?:\s+(.*)$/
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/
/** A line of nothing but HTML tags (a table's `</td><td>`): no words to keep. */
const TAGS_ONLY = /^\s*(<\/?[A-Za-z][^<>]*>\s*)+$/
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }
const ESCAPABLE = /[!-\/:-@\[-`{-~]/

/** A heading's words (`## Title ##` is `Title`), or null for a line that is no heading. */
function headingOf(line: string): string | null {
  const text = line.trimStart()
  let hashes = 0
  while (hashes < text.length && text[hashes] === '#') hashes++
  if (hashes < 1 || hashes > 6 || (text[hashes] !== ' ' && text[hashes] !== '\t')) return null
  let words = text.slice(hashes).trim()
  let end = words.length
  while (end > 0 && words[end - 1] === '#') end--
  if (end < words.length && (end === 0 || words[end - 1] === ' ' || words[end - 1] === '\t')) words = words.slice(0, end).trimEnd()
  return words
}

/** Whether a line is the rule under a table's head (`| --- | :-: |`): only `|`, `:`, `-` and spaces. */
function isTableRule(line: string): boolean {
  let pipe = false
  let dash = false
  for (const c of line) {
    if (c === '|') pipe = true
    else if (c === '-') dash = true
    else if (c !== ':' && c !== ' ' && c !== '\t') return false
  }
  return pipe && dash
}

/** Reads a description's Markdown into blocks; never throws (an input it cannot read is one paragraph of its text). */
export function readMarkdown(source: string): Block[] {
  try {
    return readBlocks(source)
  } catch {
    const text = source.replace(/\s+/g, ' ').trim()
    return text ? [{ kind: 'paragraph', runs: [{ text, code: false }] }] : []
  }
}

function readBlocks(source: string): Block[] {
  const lines = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  /** The block lines are being added to: a paragraph or an item, until a blank line or another block. */
  let open: { block: Block; parts: string[] } | null = null
  const close = (): void => {
    const current = open
    if (!current) return
    open = null
    const runs = readInline(current.parts.join(' '))
    if (runs.length > 0) {
      current.block.runs = runs
      blocks.push(current.block)
    }
  }
  const start = (kind: 'paragraph' | 'item', text: string): void => {
    close()
    open = { block: { kind, runs: [] }, parts: [text] }
  }
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]
    steps += line.length + 1
    const fence = FENCE.exec(line)
    if (fence) {
      close()
      const code: string[] = []
      let end = at + 1
      for (; end < lines.length; end++) {
        steps += lines[end].length + 1
        if (lines[end].trimStart().startsWith(fence[2])) break
        code.push(lines[end].startsWith(fence[1]) ? lines[end].slice(fence[1].length) : lines[end].trimStart())
      }
      at = end
      const text = code.join('\n').trimEnd()
      if (text.trim()) blocks.push({ kind: 'code', runs: [{ text, code: true }] })
      continue
    }
    const trimmed = line.trim()
    // A blank line, a rule, an admonition's `:::` line, a line of HTML tags: no words, an end.
    if (!trimmed || RULE.test(line) || trimmed.startsWith(':::') || TAGS_ONLY.test(line) || isTableRule(trimmed)) {
      close()
      continue
    }
    const heading = headingOf(line)
    if (heading !== null) {
      start('paragraph', heading)
      close()
      continue
    }
    const definition = DEFINITION.exec(line)
    if (definition) {
      // `- : text` describes the item over it: a member's section opens with its signature there.
      const term = open as { block: Block; parts: string[] } | null
      if (term && term.block.kind === 'item' && blocks.length === 0) open = null
      start('paragraph', definition[1])
      continue
    }
    if (trimmed.startsWith('|')) {
      const cells = trimmed.replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim()).filter(Boolean)
      start('paragraph', cells.join(' · '))
      close()
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      start('item', item[1])
      continue
    }
    const current = open as { block: Block; parts: string[] } | null
    if (current) current.parts.push(trimmed)
    else start('paragraph', trimmed)
  }
  close()
  return blocks
}

const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c)
const isSpace = (c: string | undefined): boolean => c === undefined || c === ' ' || c === '\t' || c === '\n'

/** No match: a bracket, parenthesis or code span that nothing closes. */
const NONE = -1
/** A bracket or parenthesis nested past `MAX_NESTING`: read as text. */
const DEEP = -2

/**
 * One line of Markdown's inline syntax into runs: code apart, links by their words, markers gone.
 * Two passes, each visiting every character once: the first finds where each code span, bracket
 * and parenthesis closes, the second writes the runs.
 */
export function readInline(text: string): Run[] {
  const n = text.length
  // Where each run of backticks starts, and the next run of the same width after it.
  const tickWidth = new Int32Array(n)
  const nextTicks = new Int32Array(n).fill(NONE)
  for (let at = 0; at < n; at++) {
    steps++
    if (text[at] !== '`') continue
    let end = at
    while (end < n && text[end] === '`') end++
    tickWidth[at] = end - at
    steps += end - at
    at = end - 1
  }
  const lastOfWidth = new Map<number, number>()
  for (let at = n - 1; at >= 0; at--) {
    steps++
    const width = tickWidth[at]
    if (width === 0) continue
    nextTicks[at] = lastOfWidth.get(width) ?? NONE
    lastOfWidth.set(width, at)
  }
  // Pass 1: escapes, code spans (each to its closing run, else to the end: cut short) and the
  // brackets and parentheses outside them, matched with stacks.
  const codeEnd = new Int32Array(n).fill(NONE)
  const escaped = new Uint8Array(n)
  const closes = new Int32Array(n).fill(NONE)
  const brackets: number[] = []
  const parens: number[] = []
  for (let at = 0; at < n; at++) {
    steps++
    const c = text[at]
    if (c === '\\' && at + 1 < n && ESCAPABLE.test(text[at + 1])) {
      escaped[at] = 1
      at++
    } else if (tickWidth[at] > 0) {
      const closer = nextTicks[at]
      codeEnd[at] = closer === NONE ? n : closer
      at = closer === NONE ? n : closer + tickWidth[at] - 1
    } else if (c === '[' || c === '(') {
      const stack = c === '[' ? brackets : parens
      if (stack.length < MAX_NESTING) stack.push(at)
      else {
        closes[at] = DEEP
        stack.push(DEEP)
      }
    } else if (c === ']' || c === ')') {
      const stack = c === ']' ? brackets : parens
      const opened = stack.pop()
      if (opened !== undefined && opened >= 0) closes[opened] = at
    }
  }
  // Pass 2: the runs. A link's words are read in place; at its `]` the address is skipped.
  const runs: Run[] = []
  const add = (piece: string, code: boolean): void => {
    if (!piece) return
    const last = runs[runs.length - 1]
    if (last && last.code === code) last.text += piece
    else runs.push({ text: piece, code })
  }
  /** Where reading goes on after a link's `]`: after its address, or the end when the address is cut short. */
  const resume = new Map<number, number>()
  let at = 0
  while (at < n) {
    steps++
    const c = text[at]
    if (escaped[at]) {
      add(text[at + 1], false)
      at += 2
      continue
    }
    if (codeEnd[at] !== NONE) {
      const width = tickWidth[at]
      let inner = text.slice(at + width, codeEnd[at])
      // One space each side of code that is not all spaces is the span's padding.
      if (inner.length >= 2 && inner[0] === ' ' && inner[inner.length - 1] === ' ' && inner.trim()) inner = inner.slice(1, -1)
      add(inner, true)
      at = codeEnd[at] === n ? n : codeEnd[at] + width
      continue
    }
    const bracket = c === '[' ? at : c === '!' && text[at + 1] === '[' ? at + 1 : NONE
    if (bracket !== NONE) {
      const close = closes[bracket]
      if (close === DEEP) {
        add(text.slice(at, bracket + 1), false)
        at = bracket + 1
        continue
      }
      if (close === NONE) {
        // A link's text cut short: its words, without the bracket.
        if (c === '!') add('!', false)
        at = bracket + 1
        continue
      }
      if (text[close + 1] === '(') {
        const end = closes[close + 1]
        // An address cut short (or nested past the bound) ends the text.
        resume.set(close, end >= 0 ? end + 1 : n)
        at = bracket + 1
        continue
      }
      // `[text]` with no address: the text as written.
      if (c === '!') add('!', false)
      add('[', false)
      at = bracket + 1
      continue
    }
    if (c === ']' && resume.has(at)) {
      at = resume.get(at) as number
      continue
    }
    if ((c === '*' && text[at + 1] === '*') || (c === '~' && text[at + 1] === '~') || (c === '_' && text[at + 1] === '_' && !isWord(text[at - 1]))) {
      at += 2
      continue
    }
    if (c === '*' || c === '_') {
      // Emphasis opens before a word and closes after one, never inside a word (`COLOUR_GREEN`).
      const before = text[at - 1]
      const after = text[at + 1]
      const opens = !isSpace(after) && !isWord(before)
      const closes = !isSpace(before) && !isWord(after)
      if ((opens || closes) && !(c === '*' && isSpace(before) && isSpace(after))) {
        at++
        continue
      }
    }
    if (c === '&') {
      const entity = /^&(#?\w{1,6});/.exec(text.slice(at, at + 9))
      if (entity && ENTITIES[entity[1]] !== undefined) {
        add(ENTITIES[entity[1]], false)
        at += entity[0].length
        continue
      }
    }
    if (c === '<') {
      const br = /^<br\s?\/?>/i.exec(text.slice(at, at + 6))
      if (br) {
        add(' ', false)
        at += br[0].length
        continue
      }
    }
    add(c, false)
    at++
  }
  // Words with single spaces; code as written.
  const out: Run[] = []
  for (const run of runs) {
    const piece = run.code ? run.text : run.text.replace(/\s+/g, ' ')
    if (piece) out.push({ text: piece, code: run.code })
  }
  if (out.length > 0 && !out[0].code) out[0].text = out[0].text.trimStart()
  const last = out[out.length - 1]
  if (last && !last.code) last.text = last.text.trimEnd()
  return out.filter((run) => run.text !== '')
}

/** A block's text, its runs joined. */
export const blockText = (block: Block): string => block.runs.map((run) => run.text).join('')

/** The blocks' text, one line per block: for a test, and to tell whether there is any. */
export const blocksText = (blocks: readonly Block[]): string => blocks.map(blockText).join('\n')

/** The blocks cut to at most `max` characters of text, the last one ended with `…` when cut. */
export function cutBlocks(blocks: readonly Block[], max: number): Block[] {
  const out: Block[] = []
  let left = max
  for (const block of blocks) {
    const length = blockText(block).length
    if (length <= left) {
      out.push(block)
      left -= length
      continue
    }
    const runs: Run[] = []
    let room = Math.max(0, left - 1)
    for (const run of block.runs) {
      if (room <= 0) break
      const piece = run.text.length <= room ? run.text : run.text.slice(0, room).trimEnd()
      runs.push({ text: piece, code: run.code })
      room -= run.text.length
    }
    const last = runs[runs.length - 1]
    if (last && !last.code) last.text += '…'
    else runs.push({ text: '…', code: false })
    out.push({ kind: block.kind, runs })
    break
  }
  return out
}

/** The blocks with `…` after their last words: in its last run, or as a paragraph after code. */
function withEllipsis(blocks: Block[]): Block[] {
  const last = blocks[blocks.length - 1]
  if (!last || last.kind === 'code') return [...blocks, { kind: 'paragraph', runs: [{ text: '…', code: false }] }]
  const runs = [...last.runs]
  const run = runs[runs.length - 1]
  if (run && !run.code) runs[runs.length - 1] = { text: `${run.text.trimEnd()}…`, code: false }
  else runs.push({ text: '…', code: false })
  return [...blocks.slice(0, -1), { kind: last.kind, runs }]
}

/**
 * Whole blocks while their words fit in `max` characters and they are at most `maxBlocks`, then
 * `…`: a long description ends at a block's end, never inside one. A first block that alone is
 * longer is cut inside (`cutBlocks`), so something is always shown.
 */
export function cutAtBlock(blocks: readonly Block[], max: number, maxBlocks = Infinity): Block[] {
  let left = max
  for (let at = 0; at < blocks.length; at++) {
    if (at >= maxBlocks && at > 0) return withEllipsis(blocks.slice(0, at))
    const length = blockText(blocks[at]).length
    if (length <= left) {
      left -= length
      continue
    }
    return at === 0 ? cutBlocks(blocks, max) : withEllipsis(blocks.slice(0, at))
  }
  return [...blocks]
}

/**
 * The first block only, a short description: whole when it fits in `max` (the documentation page
 * says the rest), else cut inside with `…`.
 */
export function firstBlock(blocks: readonly Block[], max: number): Block[] {
  return cutAtBlock(blocks.slice(0, 1), max)
}
