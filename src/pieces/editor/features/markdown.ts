// The description of a `dw.*` class or member as `b2c docs read` gives it (Markdown: links to other
// pages, lists, inline code, fenced code, a signature repeated over its description, admonitions,
// tables) read into a short list of blocks of plain text and code runs, which the pop-ups draw with
// `textContent`: nothing here ever becomes markup. A link is kept by its words only (its address
// is dropped), emphasis markers and escapes go, and the first list item of a member's section, the
// signature the hover already shows over it, is not repeated. A text cut short (in a link, in code)
// keeps what it has. The whole text is read first, then `cutBlocks` holds it to a pop-up's maximum.
// Pure and with no imports: the editor's frame loads it.

/** A piece of a block's text: code (`inline code`, a fenced block's line) or plain words. */
export type Run = { text: string; code: boolean }

/** A paragraph, a list item, or a block of code. */
export type Block = { kind: 'paragraph' | 'item' | 'code'; runs: Run[] }

const FENCE = /^(\s*)(`{3,}|~{3,})/
const RULE = /^\s*(\*{3,}|-{3,}|_{3,})\s*$/
const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/
const DEFINITION = /^\s*(?:[-*+]\s+)?:\s+(.*)$/
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/
const TABLE_RULE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*\|?\s*$/
/** A line of nothing but HTML tags (a table's `</td><td>`): no words to keep. */
const TAGS_ONLY = /^\s*(<\/?[A-Za-z][^<>]*>\s*)+$/
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

/** Reads a description's Markdown into blocks; never throws. */
export function readMarkdown(source: string): Block[] {
  const lines = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  /** The block lines are being added to: a paragraph or an item, until a blank line or another block. */
  let open: { block: Block; text: string } | null = null
  const close = (): void => {
    if (!open) return
    const runs = readInline(open.text)
    if (runs.length > 0) {
      open.block.runs = runs
      blocks.push(open.block)
    }
    open = null
  }
  const start = (kind: 'paragraph' | 'item', text: string): void => {
    close()
    open = { block: { kind, runs: [] }, text }
  }
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]
    const fence = FENCE.exec(line)
    if (fence) {
      close()
      const code: string[] = []
      let end = at + 1
      for (; end < lines.length; end++) {
        if (lines[end].trimStart().startsWith(fence[2])) break
        code.push(lines[end].startsWith(fence[1]) ? lines[end].slice(fence[1].length) : lines[end].trimStart())
      }
      at = end
      const text = code.join('\n').replace(/\s+$/, '')
      if (text.trim()) blocks.push({ kind: 'code', runs: [{ text, code: true }] })
      continue
    }
    const trimmed = line.trim()
    // A blank line, a rule, an admonition's `:::` line, a line of HTML tags: no words, an end.
    if (!trimmed || RULE.test(line) || trimmed.startsWith(':::') || TAGS_ONLY.test(line) || TABLE_RULE.test(line)) {
      close()
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      start('paragraph', heading[1])
      close()
      continue
    }
    const definition = DEFINITION.exec(line)
    if (definition) {
      // `- : text` describes the item over it: a member's section opens with its signature there.
      const term = open as { block: Block; text: string } | null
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
    if (open) (open as { block: Block; text: string }).text += ` ${trimmed}`
    else start('paragraph', trimmed)
  }
  close()
  return blocks
}

/** Where the backtick run that closes one of `width` backticks starts, from `from`; -1 when none does. */
function closingTicks(text: string, from: number, width: number): number {
  for (let at = from; at < text.length; at++) {
    if (text[at] !== '`') continue
    let end = at
    while (end < text.length && text[end] === '`') end++
    if (end - at === width) return at
    at = end - 1
  }
  return -1
}

/** Where the `]` that closes a link's text opened at `open` is; -1 when the text is cut short. */
function closingBracket(text: string, open: number): number {
  let depth = 0
  for (let at = open; at < text.length; at++) {
    const c = text[at]
    if (c === '\\') at++
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) return at
  }
  return -1
}

/** Where the `)` that closes a link's address opened at `open` is; -1 when the address is cut short. */
function closingParen(text: string, open: number): number {
  let depth = 0
  for (let at = open; at < text.length; at++) {
    const c = text[at]
    if (c === '\\') at++
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return at
  }
  return -1
}

const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c)
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c)

/** One line of Markdown's inline syntax into runs: code apart, links by their words, markers gone. */
export function readInline(text: string): Run[] {
  const runs: Run[] = []
  const add = (piece: string, code: boolean): void => {
    if (!piece) return
    const last = runs[runs.length - 1]
    if (last && last.code === code) last.text += piece
    else runs.push({ text: piece, code })
  }
  let at = 0
  while (at < text.length) {
    const c = text[at]
    if (c === '\\' && at + 1 < text.length && /[!-\/:-@\[-`{-~]/.test(text[at + 1])) {
      add(text[at + 1], false)
      at += 2
      continue
    }
    if (c === '`') {
      let end = at
      while (end < text.length && text[end] === '`') end++
      const width = end - at
      const close = closingTicks(text, end, width)
      // Cut short before its end: what is there is code.
      const inner = close === -1 ? text.slice(end) : text.slice(end, close)
      add(inner.replace(/^ (.*\S.*) $/, '$1'), true)
      at = close === -1 ? text.length : close + width
      continue
    }
    if (c === '[' || (c === '!' && text[at + 1] === '[')) {
      const open = c === '!' ? at + 1 : at
      const close = closingBracket(text, open)
      if (close === -1) {
        // A link's text cut short: its words, without the bracket.
        at = open + 1
        continue
      }
      const words = text.slice(open + 1, close)
      if (text[close + 1] === '(') {
        const end = closingParen(text, close + 1)
        for (const run of readInline(words)) add(run.text, run.code)
        // An address cut short ends the text.
        at = end === -1 ? text.length : end + 1
        continue
      }
      // `[text]` with no address: the text as written.
      add('[', false)
      for (const run of readInline(words)) add(run.text, run.code)
      add(']', false)
      at = close + 1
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
      const entity = /^&(#?\w+);/.exec(text.slice(at, at + 10))
      if (entity && ENTITIES[entity[1]] !== undefined) {
        add(ENTITIES[entity[1]], false)
        at += entity[0].length
        continue
      }
    }
    if (c === '<' && /^<br\s*\/?>/i.test(text.slice(at, at + 6))) {
      add(' ', false)
      at = text.indexOf('>', at) + 1
      continue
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
