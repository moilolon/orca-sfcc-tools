// What the API reference says of each module, read from the module itself: the first sentence of
// the `//` block that opens the file, and the group of the reference it is listed under, from its
// folder. Pure, so its test needs no TypeDoc; scripts/typedoc-plugin.ts hands it to TypeDoc.

/** The groups of the reference, in the order the index lists them. */
export const GROUPS = [
  'Core',
  'Sandbox',
  'Errors',
  'Debugger',
  'Engine',
  'Engine: js',
  'Engine: isml',
  'Engine: checkout',
  'Engine: query',
  'Engine: problems',
  'Engine: dw',
  'Editor',
  'ISML',
  'Panel and worker'
] as const

export type Group = (typeof GROUPS)[number]

const PIECES: Record<string, Group> = {
  sandbox: 'Sandbox',
  errors: 'Errors',
  debugger: 'Debugger',
  editor: 'Editor',
  isml: 'ISML'
}

const ENGINE_PARTS: Record<string, Group> = {
  js: 'Engine: js',
  isml: 'Engine: isml',
  checkout: 'Engine: checkout',
  query: 'Engine: query',
  problems: 'Engine: problems',
  dw: 'Engine: dw'
}

/**
 * The group of a module, from its path relative to `src/` with `/` between parts
 * (`pieces/engine/js/lexer.ts`); null for a path outside every group.
 */
export function groupOf(path: string): Group | null {
  const parts = path.split('/')
  if (parts[0] === 'core') return 'Core'
  if (parts[0] === 'panel' || parts[0] === 'worker' || path === 'protocol.ts') return 'Panel and worker'
  if (parts[0] !== 'pieces' || parts.length < 3) return null
  if (parts[1] === 'engine') return (parts.length > 3 && ENGINE_PARTS[parts[2]]) || 'Engine'
  return PIECES[parts[1]] ?? null
}

/**
 * The name a module is listed under: its path relative to `src/` without its extension, and
 * without `pieces/` (`engine/js/lexer`, `core/b2c`, `protocol`).
 */
export function moduleName(path: string): string {
  return path.replace(/\.tsx?$/, '').replace(/^pieces\//, '')
}

/**
 * The text of the `//` block that opens a file, as one paragraph: its first lines that are line
 * comments, up to the first empty comment line or the first line that is not a comment. Null
 * when the file opens with anything else.
 */
export function headerComment(text: string): string | null {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/)
  const words: string[] = []
  for (const line of lines) {
    const match = /^\s*\/\/(?!\/)(.*)$/.exec(line)
    if (!match) break
    const body = match[1].trim()
    if (body === '') {
      if (words.length > 0) break
      continue
    }
    words.push(body)
  }
  return words.length > 0 ? words.join(' ') : null
}

const ABBREVIATIONS = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf)$/i

/**
 * The first sentence of a paragraph: up to the first `.`, `?` or `!` outside backticks that ends
 * the paragraph or is followed by a space and a word that starts a sentence (a capital, a quote,
 * a backtick, a parenthesis, or a file's name or path such as `app.ts` or `src/protocol.ts`, which
 * the headers write in lower case at the start of a sentence). A period inside a name or a path
 * (`dw.json`, `6.3`, `src/protocol.ts`) or after an
 * abbreviation (`e.g.`) ends nothing. The whole paragraph when no sentence ends in it.
 */
export function firstSentence(paragraph: string): string {
  const text = paragraph.trim()
  let inCode = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '`') inCode = !inCode
    if (inCode || (char !== '.' && char !== '?' && char !== '!')) continue
    const rest = text.slice(i + 1)
    if (rest.length === 0) return text
    if (!/^\s+(?:[A-Z"'`(]|[\w.-]*(?:\/[\w.-]+)*\.(?:tsx?|jsx?|json)\b)/.test(rest)) continue
    if (char === '.' && ABBREVIATIONS.test(text.slice(0, i))) continue
    return text.slice(0, i + 1)
  }
  return text
}

/** The one-line summary of a module, from its text; null when it opens with no `//` block. */
export function moduleSummary(text: string): string | null {
  const header = headerComment(text)
  return header === null ? null : firstSentence(header)
}
